import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

import { GameData } from '../../src/data/gameData.js';
import { GameEngine } from '../../src/core/gameEngine.js';
import { SoundEngine } from '../../src/audio/soundEngine.js';
import { StorageService } from '../../src/net/storage.js';
import { electMapMonsterHost } from '../../src/net/openFieldHost.js';
import {
  GM_ISOLATION_ERROR_CODE,
  isGmCharacter,
  checkGmEconomyActionAllowed,
  filterGmItemCatalog,
  buildAllCollectionSealsList
} from '../../src/core/gmConsole.js';
import { createGmConsolePanelController } from '../../src/ui/gmConsolePanel.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

describe('[Phase C30] 운영자(is_gm) 전용 콘솔 및 9중 물리 경제·소셜·랭킹 격리 검증', () => {
  beforeEach(() => {
    if (!SoundEngine.isMuted()) SoundEngine.toggleMute();
    vi.spyOn(StorageService, 'saveGame').mockResolvedValue({ ok: true, remote: false });
    vi.spyOn(StorageService, 'getLegendaryCooldown').mockResolvedValue({
      ok: true,
      can_claim: true,
      claimed_today: false,
      remaining_seconds: 0
    });
    vi.spyOn(StorageService, 'pushGlobalNotice').mockResolvedValue({ ok: true });
  });

  afterEach(async () => {
    await GameEngine.disconnectMultiplayer();
    vi.restoreAllMocks();
  });

  it('1) 순수 규칙 SSOT: GM 식별, 거래·소셜 차단 판정, 102종 아이템 필터 및 130인장 생성이 정확해야 한다', () => {
    expect(isGmCharacter(null)).toBe(false);
    expect(isGmCharacter({ nickname: '일반유저', isGm: false })).toBe(false);
    expect(isGmCharacter({ nickname: '카시오', isGm: true })).toBe(true);
    expect(isGmCharacter({ name: '카시오', is_gm: true })).toBe(true);

    const normalAllowed = checkGmEconomyActionAllowed({ isGm: false }, '거래');
    expect(normalAllowed.allowed).toBe(true);

    const gmBlocked = checkGmEconomyActionAllowed({ isGm: true }, '무인 위탁 거래소');
    expect(gmBlocked.allowed).toBe(false);
    expect(gmBlocked.code).toBe(GM_ISOLATION_ERROR_CODE);

    const allFiltered = filterGmItemCatalog(GameData.ITEMS, { slotFilter: 'all', rarityFilter: 'all' });
    expect(allFiltered.length).toBeGreaterThanOrEqual(102);
    expect(allFiltered.some((it) => it.id === 'holy_water')).toBe(false);

    const legendWeapons = filterGmItemCatalog(GameData.ITEMS, {
      slotFilter: 'weapon',
      rarityFilter: 'legend'
    });
    expect(legendWeapons.length).toBeGreaterThan(0);
    expect(legendWeapons.every((it) => it.slot === 'weapon')).toBe(true);

    const seals = buildAllCollectionSealsList(GameData.ITEMS);
    expect(seals).toHaveLength(130);
  });

  it('2) 직렬화 및 오픈필드 격리: GM 캐릭터는 모든 저장 아이템이 bound=true로 강제되고 몬스터 호스트 선출에서 제외된다', () => {
    const gmHero = GameData.createNewCharacter('카시오', 'wizard');
    gmHero.isGm = true;
    gmHero.consumables.conc_potion = 50;
    gmHero.bagEquips.push({
      uid: 'eq_test_1',
      templateId: 'staff_ember',
      itemId: 'staff_ember',
      name: '업화의 지팡이',
      slot: 'weapon',
      rarity: 'legendary',
      identified: true,
      affixId: 'fierce',
      randomStats: { affix_tier: 5 },
      enchant: 15,
      bound: false
    });

    const patch = StorageService.buildProgressPatch(gmHero);
    expect(Array.isArray(patch.items)).toBe(true);
    expect(patch.items.length).toBeGreaterThan(0);
    expect(patch.items.every((row) => row.bound === true)).toBe(true);

    const normalHero = GameData.createNewCharacter('일반마법사', 'wizard');
    normalHero.consumables.conc_potion = 10;
    const normalPatch = StorageService.buildProgressPatch(normalHero);
    const normalPotionRow = normalPatch.items.find((r) => r.item_id === 'conc_potion');
    expect(normalPotionRow?.bound).toBe(false);

    const nowMs = Date.now();
    const election = electMapMonsterHost(
      [
        { characterId: '00000001-gm', map: 'ash_forest', joinedAt: nowMs - 5000, isGm: true },
        { characterId: '99999999-user', map: 'ash_forest', joinedAt: nowMs - 1000, isGm: false }
      ],
      { mapId: 'ash_forest', nowMs }
    );
    expect(election.hostId).toBe('99999999-user');
    expect(election.orderedCandidateIds).toEqual(['99999999-user']);
  });

  it('3) 일반 캐릭터 권한 차단 및 GM 캐릭터의 거래·거래소·PvP·성소 각인전 양방향 격리 검증', async () => {
    const normalHero = GameData.createNewCharacter('일반유저', 'knight');
    GameEngine.startSession('1234', normalHero.nickname, '1111', normalHero);
    const deniedRes = await GameEngine.executeGmCommand('toggle_god_mode');
    expect(deniedRes.ok).toBe(false);
    expect(deniedRes.code).toBe('FORBIDDEN_NOT_GM');

    const gmHero = GameData.createNewCharacter('카시오', 'wizard');
    gmHero.isGm = true;
    GameEngine.startSession('1234', gmHero.nickname, '1111', gmHero);

    const socialRes = await GameEngine.runSocialAssetMutation(async () => ({ ok: true }));
    expect(socialRes.ok).toBe(false);
    expect(socialRes.code).toBe(GM_ISOLATION_ERROR_CODE);

    const mktRegRes = await GameEngine.registerMarketListing({ itemId: 'conc_potion', qty: 1, askPrice: 1000 });
    expect(mktRegRes.ok).toBe(false);
    expect(mktRegRes.code).toBe(GM_ISOLATION_ERROR_CODE);

    const mktBuyRes = await GameEngine.buyMarketListing('listing_123');
    expect(mktBuyRes.ok).toBe(false);
    expect(mktBuyRes.code).toBe(GM_ISOLATION_ERROR_CODE);

    const pvpRes = await GameEngine.attackPlayerTarget('target-uuid-1');
    expect(pvpRes.ok).toBe(false);
    expect(pvpRes.code).toBe(GM_ISOLATION_ERROR_CODE);

    const sanctuaryRes = await GameEngine.imprintSanctuary();
    expect(sanctuaryRes.ok).toBe(false);
    expect(sanctuaryRes.code).toBe(GM_ISOLATION_ERROR_CODE);
  });

  it('4) GM 로컬 테스트 명령: 무적·공격배율·시간대 전환·로컬 격리 보스 소환(전광판 미발송)·일괄 처치·증명의 탑 점프가 정상 동작해야 한다', async () => {
    const pushSpy = StorageService.pushGlobalNotice;
    const gmHero = GameData.createNewCharacter('카시오', 'wizard');
    gmHero.isGm = true;
    gmHero.level = 60;
    GameEngine.startSession('1234', gmHero.nickname, '1111', gmHero);
    GameEngine.enterMap('ash_forest');

    const baseAtk = GameEngine.getState().derivedStats.atk;

    const multRes = await GameEngine.executeGmCommand('set_damage_multiplier', { multiplier: 20 });
    expect(multRes.ok).toBe(true);
    expect(GameEngine.getState().derivedStats.atk).toBe(Math.round(baseAtk * 20));

    const godRes = await GameEngine.executeGmCommand('toggle_god_mode', { enabled: true });
    expect(godRes.ok).toBe(true);
    const hpBefore = GameEngine.getState().player.hp;
    const hitRes = GameEngine.applyDamageToPlayer(99999, true, { cannotEvade: true });
    expect(hitRes.damage).toBe(0);
    expect(GameEngine.getState().player.hp).toBe(hpBefore);

    const clockRes = await GameEngine.executeGmCommand('set_world_clock', { mode: 'night' });
    expect(clockRes.ok).toBe(true);
    expect(GameEngine.getWorldClock().phaseId).toBe('night');

    const bossRes = await GameEngine.executeGmCommand('spawn_boss', {
      bossId: 'ashen_archwyrm_velkor',
      allowDuplicate: true
    });
    expect(bossRes.ok).toBe(true);
    const spawnedBoss = GameEngine.getState().monsters.find(
      (m) => m.tpl.id === 'ashen_archwyrm_velkor' && m.hp > 0
    );
    expect(spawnedBoss).toBeTruthy();
    expect(spawnedBoss.gmLocalOnly).toBe(true);

    const killRes = await GameEngine.executeGmCommand('kill_nearby_mobs', { includeBoss: true });
    expect(killRes.ok).toBe(true);
    expect(killRes.killedCount).toBeGreaterThan(0);
    // GM 테스트 보스 소환 및 처치는 일반 유저 전광판 공지를 절대 발생시키지 않아야 함
    expect(pushSpy).not.toHaveBeenCalled();

    const towerJumpRes = await GameEngine.executeGmCommand('jump_proof_tower_stage', { stage: 15 });
    expect(towerJumpRes.ok).toBe(true);
    expect(GameEngine.getProofTowerState().activeRun?.stage).toBe(15);
  });

  it('5) SQL 마이그레이션 정적 감사: DB 트리거 9종, api_gm_action, 랭킹 제외 및 PvP 차단이 모두 포함되어야 한다', () => {
    const sqlPath = path.join(
      REPO_ROOT,
      'supabase',
      'migrations',
      '20270102004500_phase_c30_gm_operator_console_and_isolation.sql'
    );
    expect(fs.existsSync(sqlPath)).toBe(true);
    const sql = fs.readFileSync(sqlPath, 'utf8');

    expect(sql).toContain('add column if not exists is_gm boolean not null default false');
    expect(sql).toContain('create trigger trg_gm_force_bound_character_items');
    expect(sql).toContain('create trigger trg_gm_block_trades');
    expect(sql).toContain('create trigger trg_gm_block_trade_items');
    expect(sql).toContain('create trigger trg_gm_block_mails');
    expect(sql).toContain('create trigger trg_gm_block_guilds');
    expect(sql).toContain('create trigger trg_gm_block_guild_members');
    expect(sql).toContain('create trigger trg_gm_block_guild_warehouse_items');
    expect(sql).toContain('create trigger trg_gm_block_parties');
    expect(sql).toContain('create trigger trg_gm_block_party_members');
    expect(sql).toContain('create or replace function public.api_gm_action(');
    expect(sql).toContain('and coalesce(c.is_gm, false) = false');
    expect(sql).toContain("'code', 'GM_ISOLATION_FORBIDDEN'");
    expect(sql).toContain("notify pgrst, 'reload schema'");
  });

  it('6) GM 콘솔 UI 패널 4대 탭 렌더링 및 HUD/메뉴 모달 트리거·renderActiveModal 정합성 검증', () => {
    const makeContainer = () => ({
      innerHTML: '',
      querySelectorAll: () => [],
      querySelector: () => null
    });

    const gmHero = GameData.createNewCharacter('카시오', 'wizard');
    gmHero.isGm = true;
    gmHero.level = 60;
    GameEngine.startSession('1234', gmHero.nickname, '1111', gmHero);

    const panel = createGmConsolePanelController({
      getState: () => GameEngine.getState(),
      getGmState: () => GameEngine.getGmState(),
      executeGmCommand: (act, payload) => GameEngine.executeGmCommand(act, payload),
      onCloseModal: () => {}
    });

    const box = makeContainer();
    for (const tab of ['character', 'items', 'world', 'ops']) {
      panel.openWithContext(tab);
      panel.render(box);
      expect(box.innerHTML).toContain('data-gm-console-modal="true"');
      expect(box.innerHTML).toContain('운영자 격리 보호 활성');
    }

    // 비운영자 캐릭터는 콘솔 본문 대신 차단 안내만 렌더링
    const normalHero = GameData.createNewCharacter('일반유저', 'knight');
    GameEngine.startSession('1234', normalHero.nickname, '1111', normalHero);
    panel.render(box);
    expect(box.innerHTML).toContain('gmc-denied');

    // uiController.js & index.html 모달 라우팅 회귀 감사:
    // 1) renderActiveModal 내부 미선언 변수 `type === 'gmconsole'` 참조 금지 (`activeModalType === 'gmconsole'` 필수)
    // 2) index.html의 모든 data-modal 버튼(특히 .gm-console-hud-pill)이 bindHudButtons 클릭 셀렉터에 포함되어야 함
    const uiSrc = fs.readFileSync(path.join(REPO_ROOT, 'src', 'ui', 'uiController.js'), 'utf8');
    const renderFnBlock = uiSrc.slice(
      uiSrc.indexOf('function renderActiveModal()'),
      uiSrc.indexOf('function renderPinChangeModal(')
    );
    expect(renderFnBlock).toContain("activeModalType === 'gmconsole'");
    expect(renderFnBlock).not.toMatch(/\bif\s*\(\s*type\s*===\s*'gmconsole'/);
    expect(uiSrc).toContain('.gm-console-hud-pill[data-modal]');

    const htmlSrc = fs.readFileSync(path.join(REPO_ROOT, 'index.html'), 'utf8');
    const modalButtons = [...htmlSrc.matchAll(/<button\b[^>]*\bdata-modal="([^"]+)"[^>]*>/g)];
    expect(modalButtons.length).toBeGreaterThan(0);
    for (const match of modalButtons) {
      const tag = match[0];
      const hasBoundClass =
        tag.includes('menu-icon-btn') ||
        tag.includes('popover-menu-item') ||
        tag.includes('orb-dock-btn') ||
        tag.includes('gm-console-hud-pill');
      expect(hasBoundClass).toBe(true);
    }
  });
});
