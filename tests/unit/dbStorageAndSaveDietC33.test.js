import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect, vi, afterEach } from 'vitest';

import {
  ULTRA_LOW_QUOTA_POLICY,
  resolveEffectiveAutosaveIntervalSec
} from '../../src/core/quotaBudget.js';
import { createSaveGate } from '../../src/core/saveGate.js';
import { GameData } from '../../src/data/gameData.js';
import { StorageService } from '../../src/net/storage.js';
import { SocialService } from '../../src/net/social.js';
import { SessionManager } from '../../src/net/session.js';
import { SoundEngine } from '../../src/audio/soundEngine.js';
import { createEntitiesDomain } from '../../src/game/entities.js';
import { createCombatDomain } from '../../src/game/combat.js';
import {
  auditMigrationSql,
  extractProtectedTables
} from '../../scripts/verify-sql-settings.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const MIGRATIONS_DIR = path.join(REPO_ROOT, 'supabase', 'migrations');

describe('[Phase C33] 무료 플랜 DB 디스크(audit_log) 다이어트 & 자동저장 트래픽·페이로드 절감', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    SessionManager.clearSession?.();
    StorageService.clearSession?.();
  });

  it('1) 초저전송 쿼터 모드(ultra_low)에서 자동저장 주기가 포그라운드 2.5배(75초), 절전·백그라운드 4배(120초)로 완화되고 표준 모드는 30초를 유지해야 한다', () => {
    expect(ULTRA_LOW_QUOTA_POLICY.pollMultiplier.autosave).toBe(2.5);
    expect(ULTRA_LOW_QUOTA_POLICY.pollMultiplier.autosaveDormant).toBe(4);
    expect(ULTRA_LOW_QUOTA_POLICY.valuableLootImmediateSaveCooldownMs).toBe(45_000);

    expect(
      resolveEffectiveAutosaveIntervalSec({ baseIntervalSec: 30, ultraLow: false, pollMode: 'foreground' })
    ).toBe(30);
    expect(
      resolveEffectiveAutosaveIntervalSec({ baseIntervalSec: 30, ultraLow: true, pollMode: 'foreground' })
    ).toBe(75);
    expect(
      resolveEffectiveAutosaveIntervalSec({ baseIntervalSec: 30, ultraLow: true, pollMode: 'powerSave' })
    ).toBe(120);
    expect(
      resolveEffectiveAutosaveIntervalSec({ baseIntervalSec: 30, ultraLow: true, pollMode: 'hidden' })
    ).toBe(120);
  });

  it('2) StorageService.saveGame은 백그라운드 자동저장(allowOmitUnchangedItems) 시 인벤토리가 무변경이면 items 배열 전송을 생략해 페이로드를 90%+ 압축하고, 아이템 변경·외부 RPC·수동 저장 시에는 전체 items를 전송해야 한다', async () => {
    const sentPayloads = [];
    vi.stubGlobal('fetch', async (url, init) => {
      const fn = String(url).split('/rpc/')[1] || String(url);
      const parsedBody = init?.body ? JSON.parse(init.body) : {};
      sentPayloads.push({ fn, bodyTextLen: String(init?.body || '').length, body: parsedBody });
      const respond = (obj) => ({
        ok: true,
        status: 200,
        text: async () => JSON.stringify(obj)
      });
      if (fn === 'api_save_progress') {
        const hasItems = Boolean(parsedBody?.p_patch && 'items' in parsedBody.p_patch);
        return respond({
          ok: true,
          accepted: hasItems ? ['cur', 'exp', 'items'] : ['cur', 'exp'],
          rejected: [],
          server_state: { synced_at: '2027-01-02T00:00:00.000Z' }
        });
      }
      if (fn === 'api_shop_buy') {
        return respond({
          ok: true,
          new_cur: 4000,
          item_id: 'red_potion',
          added_qty: 10,
          total_qty: 45
        });
      }
      return respond({ ok: true });
    });

    StorageService.setSession({
      roomCode: '1234',
      nickname: '절감기사',
      token: 'tok_diet_c33',
      characterId: 'cid-diet-1'
    });

    const hero = GameData.createNewCharacter('절감기사', 'knight');
    hero.level = 55;
    hero.bagEquips = Array.from({ length: 120 }, (_, i) => ({
      ...GameData.instantiateEquip('ar_boots_1', 0),
      uid: `eq_${i}`
    }));

    // 1차 자동저장: 최초 저장이므로 전체 items 포함 전송
    const res1 = await StorageService.saveGame('1234', '절감기사', '1111', hero, {
      allowOmitUnchangedItems: true
    });
    expect(res1.ok).toBe(true);
    expect(res1.itemsOmitted).toBe(false);
    expect(Array.isArray(sentPayloads[0].body.p_patch.items)).toBe(true);
    const fullBytes = sentPayloads[0].bodyTextLen;

    // 2차 자동저장: 사냥으로 뎅(cur)·경험치(exp)·좌표만 변경되고 인벤토리는 동일 -> items 생략 전송!
    hero.cur += 850;
    hero.exp += 1200;
    hero.x += 2.5;
    const res2 = await StorageService.saveGame('1234', '절감기사', '1111', hero, {
      allowOmitUnchangedItems: true
    });
    expect(res2.ok).toBe(true);
    expect(res2.itemsOmitted).toBe(true);
    expect('items' in sentPayloads[1].body.p_patch).toBe(false);
    expect(sentPayloads[1].body.p_patch.cur).toBe(hero.cur);
    expect(sentPayloads[1].bodyTextLen).toBeLessThan(fullBytes * 0.1);

    // 3차 수동/강제 저장(allowOmitUnchangedItems 미지정): 무변경이어도 전체 items 포함 전송
    const res3 = await StorageService.saveGame('1234', '절감기사', '1111', hero);
    expect(res3.ok).toBe(true);
    expect(res3.itemsOmitted).toBe(false);
    expect(Array.isArray(sentPayloads[2].body.p_patch.items)).toBe(true);

    // 4차 자동저장: 물약 1개 소모(인벤토리 변경) -> items 자동 재포함 전송
    hero.consumables.red_potion = Math.max(0, (hero.consumables.red_potion || 10) - 1);
    const res4 = await StorageService.saveGame('1234', '절감기사', '1111', hero, {
      allowOmitUnchangedItems: true
    });
    expect(res4.ok).toBe(true);
    expect(res4.itemsOmitted).toBe(false);
    expect(Array.isArray(sentPayloads[3].body.p_patch.items)).toBe(true);

    // 5차: 상점 구매 RPC(api_shop_buy) 실행 시 캐시 자동 무효화 -> 직후 자동저장에서 items 재전송 보장
    await StorageService.buyShopItem('red_potion', 10);
    const res5 = await StorageService.saveGame('1234', '절감기사', '1111', hero, {
      allowOmitUnchangedItems: true
    });
    expect(res5.ok).toBe(true);
    expect(res5.itemsOmitted).toBe(false);
    const lastSaveCall = sentPayloads[sentPayloads.length - 1];
    expect(Array.isArray(lastSaveCall.body.p_patch.items)).toBe(true);
  });

  it('3) 일반 무옵션 드롭 픽업은 즉시 저장 RPC를 호출하지 않고 더티 표시만 남기며, 귀중품 픽업은 최초 즉시 + 45초 쓰로틀, 일반 몬스터 처치 성향 +1은 등급 전환 시에만 개별 RPC를 호출해야 한다', () => {
    if (!SoundEngine.isMuted?.()) SoundEngine.toggleMute?.();
    const saveGate = createSaveGate();
    const saveSpy = vi.fn();
    const alignRpcCalls = [];
    vi.stubGlobal('fetch', async (url, init) => {
      const fn = String(url).split('/rpc/')[1] || String(url);
      if (fn === 'api_alignment_recover') {
        alignRpcCalls.push(init?.body ? JSON.parse(init.body) : {});
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({ ok: true, alignment_score: 300 })
        };
      }
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ ok: true })
      };
    });
    SessionManager.saveSession({
      roomCode: '1234',
      nickname: '드롭절감',
      token: 'tok_align_c33',
      characterId: 'cid-align-1'
    });

    const player = GameData.createNewCharacter('드롭절감', 'knight');
    player.x = 10;
    player.y = 10;
    player.bagEquips = [];
    player.alignment = 500; // 중립(300~699)

    const state = {
      player,
      saveGate,
      monsters: [],
      actorState: {},
      socialState: { alignmentScore: 500 },
      groundDrops: [
        {
          kind: 'equip',
          templateId: 'ar_boots_1',
          identified: true,
          affixId: null,
          name: '가죽 장화',
          rarity: 'common',
          x: 10,
          y: 10
        },
        {
          kind: 'equip',
          templateId: 'gloves_wyrm_grip',
          identified: true,
          affixId: 'fierce',
          name: '맹공의 흑룡 비늘 장갑',
          rarity: 'rare',
          x: 10,
          y: 10
        },
        {
          kind: 'equip',
          templateId: 'wp_knight_3',
          identified: false,
          affixId: null,
          name: '미감정 서약의 장검',
          rarity: 'hero',
          x: 10,
          y: 10
        }
      ],
      callbacks: {}
    };
    const actions = {
      log: vi.fn(),
      saveCurrentCharacter: saveSpy,
      flushPriorityNetState: vi.fn(),
      spawnBurstParticles: vi.fn()
    };

    const entities = createEntitiesDomain({ state, actions });

    // A. 일반 무옵션 장비 줍기 -> saveGate dirty만 표시, 즉시 저장 호출 0회
    expect(entities.collectDrop(0)).toBe(true);
    expect(saveGate.isDirty()).toBe(true);
    expect(saveSpy).toHaveBeenCalledTimes(0);

    // B. 첫 귀중(접두) 장비 줍기 -> 즉시 저장 1회 호출
    expect(entities.collectDrop(0)).toBe(true);
    expect(saveSpy).toHaveBeenCalledTimes(1);

    // C. 45초 이내 연속 귀중 장비 줍기 -> 쓰로틀로 즉시 저장 생략(1회 유지)
    expect(entities.collectDrop(0)).toBe(true);
    expect(saveSpy).toHaveBeenCalledTimes(1);

    // D. 몬스터 처치 성향 회복: 중립 내부(500 -> 501)에서는 개별 api_alignment_recover RPC 미호출, 혼돈->중립 경계(299 -> 300)에서만 즉시 호출
    const normalMobTpl = Object.values(GameData.MONSTERS).find((m) => m && !m.isBoss);
    expect(normalMobTpl).toBeTruthy();
    const combat = createCombatDomain({ state, actions });
    combat.handleMonsterDeath({
      uid: 'mob_c33_1',
      tpl: normalMobTpl,
      x: 10,
      y: 10,
      slotId: 1,
      spawnSeq: 1
    });
    expect(player.alignment).toBeGreaterThan(500);
    expect(alignRpcCalls).toHaveLength(0);

    player.alignment = 299; // 혼돈 상단 경계 -> 처치 시 300(중립) 등급 전환!
    combat.handleMonsterDeath({
      uid: 'mob_c33_2',
      tpl: normalMobTpl,
      x: 10,
      y: 10,
      slotId: 2,
      spawnSeq: 2
    });
    expect(player.alignment).toBeGreaterThanOrEqual(300);
    expect(alignRpcCalls).toHaveLength(1);
  });

  it('4) Phase C33 SQL 마이그레이션이 멱등성·보호 테이블 불가침·단순 자동저장 audit_log 적재 차단·maint_purge 권한 격리를 준수해야 한다', () => {
    const sqlFile = '20270102090000_phase_c33_db_storage_and_save_traffic_diet.sql';
    const sqlPath = path.join(MIGRATIONS_DIR, sqlFile);
    expect(fs.existsSync(sqlPath)).toBe(true);
    const sql = fs.readFileSync(sqlPath, 'utf8');

    const protectedTables = extractProtectedTables(MIGRATIONS_DIR);
    const audit = auditMigrationSql(sqlFile, sql, protectedTables);
    expect(audit.nonIdempotentDdl ?? []).toEqual([]);
    expect(audit.missingSearchPath ?? []).toEqual([]);
    expect(audit.protectedViolations ?? []).toEqual([]);

    expect(sql).toContain('>= 500000');
    expect(sql).not.toContain("or 'items' = any(v_accepted)");
    expect(sql).toMatch(
      /revoke all on function public\.maint_purge_stale_game_data\([^)]*\) from public, anon, authenticated/i
    );
    expect(sql).not.toMatch(/grant execute on function public\.maint_purge_stale_game_data/i);
    const maintSectionIdx = sql.indexOf('create or replace function public.maint_purge_stale_game_data');
    expect(maintSectionIdx).toBeGreaterThan(0);
    const maintAndCleanupSql = sql.slice(maintSectionIdx);
    expect(maintAndCleanupSql).not.toMatch(
      /delete\s+from\s+public\.(characters|character_items|accounts|alignments|mails|mail_items|trades|trade_items|parties|party_members|guilds|guild_members|guild_warehouse_items|legendary_drop_claims|notices|chat_logs)\b/i
    );
    expect(sql.replace(/--.*$/gm, '')).not.toMatch(/\bvacuum\b/i);
    expect(sql).toMatch(/notify pgrst,\s*'reload schema'/i);
  });
});
