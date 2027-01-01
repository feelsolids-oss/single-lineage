import { describe, it, expect, vi, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { GameData } from '../../src/data/gameData.js';
import { StorageService } from '../../src/net/storage.js';
import { SessionManager } from '../../src/net/session.js';
import { createEntitiesDomain } from '../../src/game/entities.js';
import { createCombatDomain } from '../../src/game/combat.js';
import { createSaveGate } from '../../src/core/saveGate.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

describe('[Phase C18] 감정 옵션(흡혈의 등 8종 affix_id) 탭 종료·드롭·창고·우편·거래 전 경로 영속 보존 회귀 테스트', () => {
  const origFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = origFetch;
    SessionManager.clearSession();
    StorageService.clearSession();
    vi.restoreAllMocks();
  });

  it('1) 탭 종료·새로고침(flushPositionKeepalive) 시 거래 중이 아니면 장착·가방·개인창고 장비의 affix_id(vampiric 등)를 keepalive 패치에 포함해 즉시 저장하고, 거래 중(includeInventory=false)에는 위치만 플러시해야 한다', async () => {
    SessionManager.saveSession({
      roomCode: '1234',
      nickname: '흡혈검사',
      token: 'tok_c18_keepalive_test',
      characterId: 'char_c18_1'
    });

    const player = GameData.createNewCharacter('흡혈검사', 'knight', '1234', '1111');
    player.bagEquips = [];
    player.mapId = 'ash_forest';
    player.x = 18.4;
    player.y = 22.6;
    player.equipment.weapon = {
      uid: 'eq_wp_vamp',
      templateId: 'wp_knight_3',
      itemId: 'wp_knight_3',
      name: '서약의 장검',
      slot: 'weapon',
      equipCategory: 'weapon',
      rarity: 'hero',
      affixId: 'vampiric',
      enchant: 7
    };
    player.bagEquips.push({
      uid: 'eq_bag_keen',
      templateId: 'ring_abyss_seal',
      itemId: 'ring_abyss_seal',
      name: '심연 봉인 반지',
      slot: 'ring',
      equipCategory: 'armor',
      rarity: 'hero',
      affixId: 'keen',
      enchant: 3
    });
    player.warehouse.equips.push({
      uid: 'eq_wh_avarice',
      templateId: 'cloak_abyss_veil',
      itemId: 'cloak_abyss_veil',
      name: '심연 장막 망토',
      slot: 'cloak',
      equipCategory: 'armor',
      rarity: 'hero',
      affixId: 'avarice',
      enchant: 5
    });

    const calls = [];
    globalThis.fetch = vi.fn(async (url, init) => {
      calls.push({ url, keepalive: init?.keepalive, body: JSON.parse(init.body) });
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ ok: true })
      };
    });

    await SessionManager.flushPositionKeepalive(player, '1234', { includeInventory: true });
    expect(calls).toHaveLength(1);
    expect(calls[0].keepalive).toBe(true);
    const fullItems = calls[0].body.p_patch.items;
    expect(Array.isArray(fullItems)).toBe(true);

    const savedWeapon = fullItems.find((r) => r.item_id === 'wp_knight_3' && r.equipped === true);
    const savedRing = fullItems.find((r) => r.item_id === 'ring_abyss_seal' && r.bag_slot === 50);
    const savedWhCloak = fullItems.find((r) => r.item_id === 'cloak_abyss_veil' && r.bag_slot === 1000);
    expect(savedWeapon?.affix_id).toBe('vampiric');
    expect(savedRing?.affix_id).toBe('keen');
    expect(savedWhCloak?.affix_id).toBe('avarice');

    // 활성 1:1 거래 중(includeInventory: false)에는 items 덮어쓰기를 보내지 않고 좌표만 플러시
    await SessionManager.flushPositionKeepalive(player, '1234', { includeInventory: false });
    expect(calls).toHaveLength(2);
    expect(calls[1].body.p_patch.items).toBeUndefined();
    expect(calls[1].body.p_patch.last_map).toBe('ash_forest');
  });

  it('2) 필드 드롭에서 감정 옵션(흡혈의: vampiric) 장비를 획득하면 saveGate dirty 마킹 및 즉시 비동기 저장이 호출되어야 하며, 전설 드롭의 기존 affixId도 유지되어야 한다', async () => {
    const player = GameData.createNewCharacter('드롭보존테스터', 'knight', '1234', '1111');
    player.bagEquips = [];
    const saveGate = createSaveGate();
    const saveSpy = vi.fn(async () => ({ ok: true }));

    const state = {
      player,
      saveGate,
      groundDrops: [
        {
          kind: 'equip',
          templateId: 'wp_knight_2',
          affixId: 'vampiric',
          name: '흡혈의 다마스커스 대검',
          rarity: 'rare',
          x: 10,
          y: 10
        }
      ],
      callbacks: {}
    };
    const actions = {
      log: vi.fn(),
      saveCurrentCharacter: saveSpy,
      flushPriorityNetState: vi.fn()
    };

    const entities = createEntitiesDomain({ state, actions });
    const picked = entities.collectDrop(0);
    expect(picked).toBe(true);
    expect(player.bagEquips).toHaveLength(1);
    expect(player.bagEquips[0].affixId).toBe('vampiric');
    expect(saveGate.isDirty()).toBe(true);
    expect(saveSpy).toHaveBeenCalledTimes(1);

    // 전설 드롭 수령 시 바닥 드롭에 이미 부여된 affixId('vampiric')가 재굴림으로 소실되지 않고 그대로 보존되는지 검증
    vi.spyOn(StorageService, 'claimLegendaryDrop').mockResolvedValue({
      ok: true,
      allowed: true,
      claimed_at: '2027-01-01T03:20:00.000Z',
      remaining_seconds: 10
    });
    const combat = createCombatDomain({ state, actions });
    await combat.tryClaimLegendaryDrop(GameData.EQUIP_TEMPLATES.sword_judgment, 'boss_1', {
      x: 12,
      y: 12,
      affixId: 'vampiric'
    });
    const claimedLegend = player.bagEquips.find((e) => e.templateId === 'sword_judgment');
    expect(claimedLegend).toBeTruthy();
    expect(claimedLegend.affixId).toBe('vampiric');
  });

  it('3) Phase C18 SQL 마이그레이션과 UI 컨트롤러가 제작·공용창고·우편·1:1거래·개인창고·상점판매 전 경로에서 affix_id를 보존·표시해야 한다', () => {
    const sqlPath = path.join(
      REPO_ROOT,
      'supabase/migrations/20270101030000_phase_c18_affix_persistence_across_all_rpcs.sql'
    );
    expect(fs.existsSync(sqlPath)).toBe(true);
    const sql = fs.readFileSync(sqlPath, 'utf8');

    expect(sql).toContain('alter table public.guild_warehouse_items');
    expect(sql).toContain('alter table public.mail_items');
    expect(sql).toContain('alter table public.trade_items');
    expect(sql).toContain("'affix_social_transfer_preserved', true");
    expect(sql).toContain('v_max_total_rows integer := 220');
    expect(sql).toContain("'affix_id', coalesce(gwi.affix_id, nullif(gwi.meta->>'affix_id', ''))");
    expect(sql).toContain("'affix_id', coalesce(mi.affix_id, nullif(mi.meta->>'affix_id', ''))");
    expect(sql).toContain("'affix_id', coalesce(ti.affix_id, ci.affix_id)");
    expect(sql).toMatch(/notify pgrst,\s*'reload schema'/i);

    const uiSrc = fs.readFileSync(path.join(REPO_ROOT, 'src/ui/uiController.js'), 'utf8');
    expect(uiSrc).toContain('function formatSocialItemLabel(itemId, enhance = 0, qty = 1, affixId = null)');
    expect(uiSrc).toContain('bag_slot: e.bagSlot');
    expect(uiSrc).toContain('affix_id: e.affixId || null');
  });
});
