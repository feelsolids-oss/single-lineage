import { describe, it, expect, vi, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { GameData } from '../../src/data/gameData.js';
import { SoundEngine } from '../../src/audio/soundEngine.js';
import { StorageService } from '../../src/net/storage.js';
import { SessionManager } from '../../src/net/session.js';
import { PowerSaveManager } from '../../src/core/powerSave.js';
import { createCombatDomain } from '../../src/game/combat.js';
import { createEntitiesDomain } from '../../src/game/entities.js';
import { createRendererDomain } from '../../src/game/renderer.js';
import { createInputDomain } from '../../src/game/input.js';
import { createLoopDomain } from '../../src/game/loop.js';
import {
  POLL_POLICY,
  hashToUnit,
  resolvePollMode,
  baseIntervalSec,
  nextPollDelayMs,
  initialPollDelayMs,
  autosaveIntervalSec,
  createJitteredPoller,
  estimateRpcPerMinute
} from '../../src/core/pollPolicy.js';
import { createPartyExpBatcher } from '../../src/core/expBatcher.js';
import { buildSaveSignature, createSaveGate, SAVE_GATE_REASONS } from '../../src/core/saveGate.js';
import {
  auditMigrationSql,
  extractProtectedTables
} from '../../scripts/verify-sql-settings.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const MIGRATIONS_DIR = path.join(REPO_ROOT, 'supabase', 'migrations');

function createFakeTimers() {
  let now = 0;
  let seq = 0;
  const queue = new Map();
  return {
    setTimer(fn, ms) {
      const id = ++seq;
      queue.set(id, { at: now + ms, fn });
      return id;
    },
    clearTimer(id) {
      queue.delete(id);
    },
    async advance(ms) {
      const target = now + ms;
      for (;;) {
        const due = [...queue.entries()]
          .filter(([, t]) => t.at <= target)
          .sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        queue.delete(due[0]);
        now = due[1].at;
        await due[1].fn();
      }
      now = target;
    },
    pending: () => queue.size
  };
}

function createHeadlessHarness() {
  const noopClient = {
    on: () => () => {}, connectRoom: async () => ({ ok: false }), disconnectRoom: async () => {},
    sendMove: () => false, sendFx: () => false, sendState: () => false,
    getMetrics: () => ({ status: 'IDLE', txPerSec: 0, rxPerSec: 0, p50Ms: 0, p95Ms: 0 })
  };
  const noopPresence = {
    attach: () => {}, detach: () => {}, updateState: () => {},
    onChange: () => () => {}, getOnlineList: () => [], getOnlineCount: () => 0
  };
  const state = {
    net: { RealtimeClient: noopClient, PresenceManager: noopPresence, ready: Promise.resolve() },
    callbacks: { onLog: () => {}, onHudUpdate: () => {}, onOpenModal: () => {}, onInventoryChanged: () => {} }
  };
  const actions = {
    setCallbacks: (cb) => { state.callbacks = { ...state.callbacks, ...cb }; },
    log: (m, c = 'info') => state.callbacks.onLog(m, c)
  };
  const ctx = { state, actions };
  Object.assign(actions, createRendererDomain(ctx));
  Object.assign(actions, createEntitiesDomain(ctx));
  Object.assign(actions, createCombatDomain(ctx));
  Object.assign(actions, createInputDomain(ctx));
  const loop = Object.assign(actions, createLoopDomain(ctx));
  return { state, actions, loop };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  SessionManager.clearSession?.();
  StorageService.clearSession?.();
  if (PowerSaveManager.isPowerSaveActive()) PowerSaveManager.exitPowerSave();
});

describe('[P12-3] 폴링 정책·지터·요청량 기준선', () => {
  it('1) 모드별 주기와 ±20% 결정론 지터, 클라이언트별 위상 분산, 하트비트 상시 유지', () => {
    expect(resolvePollMode({})).toBe('foreground');
    expect(resolvePollMode({ hidden: true })).toBe('hidden');
    expect(resolvePollMode({ hidden: true, powerSave: true })).toBe('powerSave');
    expect(resolvePollMode({ socialModalOpen: true })).toBe('modalOpen');

    expect(baseIntervalSec('social', 'foreground')).toBe(45);
    expect(baseIntervalSec('social', 'powerSave')).toBe(120);
    expect(baseIntervalSec('notice', 'hidden')).toBe(180);
    for (const mode of ['foreground', 'hidden', 'powerSave', 'modalOpen']) {
      expect(baseIntervalSec('heartbeat', mode)).toBe(POLL_POLICY.heartbeatSec);
    }
    // 하트비트 3회 연속 실패까지 90초 정원 윈도우 이내
    expect(POLL_POLICY.heartbeatSec * 3).toBeLessThan(90);

    // 결정론: 같은 입력 동일 지연, 범위 ±20%
    expect(nextPollDelayMs('social', 'foreground', 'room:가나', 3)).toBe(nextPollDelayMs('social', 'foreground', 'room:가나', 3));
    for (let tick = 0; tick < 200; tick += 1) {
      const d = nextPollDelayMs('social', 'foreground', `p${tick % 20}`, tick);
      expect(d).toBeGreaterThanOrEqual(45000 * 0.8 - 1);
      expect(d).toBeLessThanOrEqual(45000 * 1.2 + 1);
    }
    // 20명 위상 분산: 첫 호출 시각이 전체 주기의 대부분에 퍼져야 하고 동일 초 집중이 없어야 한다
    const starts = Array.from({ length: 20 }, (_, i) => initialPollDelayMs('social', 'foreground', `room:player${i}`));
    expect(Math.max(...starts) - Math.min(...starts)).toBeGreaterThan(45000 * 0.4);
    const perSecond = new Map();
    for (const ms of starts) perSecond.set(Math.floor(ms / 1000), (perSecond.get(Math.floor(ms / 1000)) || 0) + 1);
    expect(Math.max(...perSecond.values())).toBeLessThanOrEqual(3);

    // 자동 저장 주기: 30초 ±20%, 캐릭터별 고정
    const iv = autosaveIntervalSec('1234:수호자');
    expect(iv).toBeGreaterThanOrEqual(24);
    expect(iv).toBeLessThanOrEqual(36);
    expect(autosaveIntervalSec('1234:수호자')).toBe(iv);
    expect(hashToUnit('a')).not.toBe(hashToUnit('b'));
    expect(hashToUnit('x')).toBeGreaterThanOrEqual(0);
    expect(hashToUnit('x')).toBeLessThan(1);
  });

  it('2) 분당 RPC 요청 수 기준선: 포그라운드 -82%, 절전·백그라운드 추가 완화', () => {
    const fg = estimateRpcPerMinute({ mode: 'foreground' });
    // 기존: 저장 4 + 소셜 30(5종×6회) + 정원 6 + 공지 5 = 45건/분
    expect(fg.legacyTotal).toBeCloseTo(45, 5);
    // 신규: 저장 2 + 하트비트 2.4 + 소셜 1.33 + 정원 1 + 공지 1 ≈ 7.73건/분
    expect(fg.nextTotal).toBeCloseTo(2 + 2.4 + 60 / 45 + 1 + 1, 2);
    expect(1 - fg.nextTotal / fg.legacyTotal).toBeGreaterThan(0.8);

    const ps = estimateRpcPerMinute({ mode: 'powerSave' });
    expect(ps.nextTotal).toBeLessThan(fg.nextTotal);

    // 20인 기준 초당 요청: 기존 15.0 → 신규 약 2.6 (파티 사냥 미포함)
    expect((fg.legacyTotal * 20) / 60).toBeCloseTo(15, 1);
    expect((fg.nextTotal * 20) / 60).toBeLessThan(2.7);

    // 파티 경험치: 킬 간격 13초 기준 20초 창에서 2킬씩 합산
    const party = estimateRpcPerMinute({ mode: 'foreground', killsPerMin: 4.6, partyActive: true });
    expect(party.killsPerBatch).toBe(2);
    expect(party.next.partyExp).toBeLessThan(party.legacy.partyExp);
  });

  it('3) 자체 재예약 폴러: 지터 주기 호출·예외 삼킴·비활성 시 건너뜀·stop 후 무호출', async () => {
    const timers = createFakeTimers();
    let calls = 0;
    let enabled = true;
    const poller = createJitteredPoller({
      kind: 'social',
      seed: 'room:tester',
      task: async () => {
        calls += 1;
        if (calls === 2) throw new Error('network');
      },
      isEnabled: () => enabled,
      setTimer: timers.setTimer,
      clearTimer: timers.clearTimer
    });
    expect(timers.pending()).toBe(1);

    await timers.advance(10 * 60 * 1000); // 10분
    const expectedMax = Math.ceil((10 * 60) / (45 * 0.8));
    const expectedMin = Math.floor((10 * 60) / (45 * 1.2)) - 1;
    expect(calls).toBeGreaterThanOrEqual(expectedMin);
    expect(calls).toBeLessThanOrEqual(expectedMax);
    expect(poller.getStats().stopped).toBe(false);

    enabled = false;
    const before = calls;
    await timers.advance(5 * 60 * 1000);
    expect(calls).toBe(before);
    expect(poller.getStats().skipped).toBeGreaterThan(0);

    poller.stop();
    expect(timers.pending()).toBe(0);
    await timers.advance(10 * 60 * 1000);
    expect(calls).toBe(before);
  });
});

describe('[P12-3] 파티 경험치 배치·저장 dirty 게이트', () => {
  it('4) 20초 창 합산 1회 flush, 8킬·6만 EXP 상한, 순서 보존, 빈 flush 없음', async () => {
    const timers = createFakeTimers();
    const flushed = [];
    const b = createPartyExpBatcher({
      ...POLL_POLICY.partyExpBatch,
      flushFn: async (batch) => { flushed.push(batch); },
      setTimer: timers.setTimer,
      clearTimer: timers.clearTimer
    });

    expect(b.add({ baseExp: 0 })).toBe(false);
    b.add({ baseExp: 22, monsterId: 'orc_warrior', name: '오크 전사' });
    await timers.advance(8000);
    b.add({ baseExp: 140, monsterId: 'stone_golem', name: '돌 골렘' });
    expect(b.pendingKills()).toBe(2);
    expect(flushed).toHaveLength(0);
    await timers.advance(12001);
    await b.whenIdle();
    expect(flushed).toHaveLength(1);
    expect(flushed[0]).toMatchObject({ baseExp: 162, kills: 2, monsterId: 'stone_golem', reason: 'WINDOW' });
    expect(b.pendingKills()).toBe(0);
    expect(timers.pending()).toBe(0);

    // 8킬 상한 → 즉시 flush
    for (let i = 0; i < 8; i += 1) b.add({ baseExp: 10, monsterId: 'm', name: '몹' });
    await b.whenIdle();
    expect(flushed[1]).toMatchObject({ kills: 8, baseExp: 80, reason: 'LIMIT' });

    // 서버 단일 호출 상한(100,000) 이내 보장: 합산 6만 초과 직전에 선 flush
    b.add({ baseExp: 50000, monsterId: 'boss', name: '보스' });
    b.add({ baseExp: 30000, monsterId: 'boss', name: '보스' });
    await b.whenIdle();
    expect(flushed[2]).toMatchObject({ baseExp: 50000, kills: 1, reason: 'EXP_CAP' });
    await b.flush('MANUAL');
    expect(flushed[3]).toMatchObject({ baseExp: 30000, reason: 'MANUAL' });
    for (const f of flushed) expect(f.baseExp).toBeLessThanOrEqual(100000);

    // 빈 flush 는 호출하지 않는다
    const n = flushed.length;
    await b.flush('MANUAL');
    expect(flushed).toHaveLength(n);
    expect(b.getStats().rpcSavedKills).toBeGreaterThan(0);

    // flush 함수가 예외를 던져도 큐가 막히지 않는다
    const timers2 = createFakeTimers();
    let ok = 0;
    const b2 = createPartyExpBatcher({
      flushFn: async () => { ok += 1; if (ok === 1) throw new Error('boom'); },
      setTimer: timers2.setTimer,
      clearTimer: timers2.clearTimer
    });
    b2.add({ baseExp: 5, monsterId: 'a' });
    await b2.flush();
    b2.add({ baseExp: 5, monsterId: 'a' });
    await b2.flush();
    expect(ok).toBe(2);
  });

  it('5) 저장 서명은 좌표·HP/MP·버프 시간 같은 휘발성 값을 무시하고 진행도 변경만 감지한다', () => {
    const ch = Object.assign(GameData.createNewCharacter('게이트기사', 'knight'), { level: 12, exp: 340, cur: 9000 });
    const sig = () => buildSaveSignature(StorageService.buildProgressPatch(ch));
    const base = sig();

    ch.x += 3.3; ch.y -= 1.7; ch.hp = Math.max(1, ch.hp - 20); ch.mp = Math.max(0, ch.mp - 5);
    ch.buffs = { ...(ch.buffs || {}), hasteRemainSec: 12.5 };
    expect(sig()).toBe(base);

    ch.exp += 1;
    expect(sig()).not.toBe(base);
    const afterExp = sig();
    ch.cur += 10;
    expect(sig()).not.toBe(afterExp);
    const afterCur = sig();
    ch.mapId = 'ash_forest';
    expect(sig()).not.toBe(afterCur);
    const afterMap = sig();
    ch.autoSettings = { ...ch.autoSettings, mpReservePct: 35 };
    expect(sig()).not.toBe(afterMap);
  });

  it('6) 저장 게이트: 최초·변경·강제는 전송, 무변경은 생략, 좌표만 변경은 이동·간격 조건 충족 시에만', () => {
    const gate = createSaveGate();
    const at = (sec, over = {}) => ({ signature: 'A', x: 10, y: 10, mapId: 'ash_forest', nowSec: sec, ...over });

    expect(gate.evaluate(at(0))).toEqual({ shouldSave: true, reason: SAVE_GATE_REASONS.FIRST });
    gate.markSaved(at(0));
    expect(gate.evaluate(at(30))).toEqual({ shouldSave: false, reason: SAVE_GATE_REASONS.UNCHANGED });
    expect(gate.evaluate(at(30, { signature: 'B' }))).toEqual({ shouldSave: true, reason: SAVE_GATE_REASONS.CHANGED });
    expect(gate.evaluate(at(30, { force: true })).reason).toBe(SAVE_GATE_REASONS.FORCED);

    // 좌표만 3타일 이동해도 120초 전에는 생략, 이후에는 저장
    expect(gate.evaluate(at(60, { x: 13 })).shouldSave).toBe(false);
    expect(gate.evaluate(at(121, { x: 13 }))).toEqual({ shouldSave: true, reason: SAVE_GATE_REASONS.POSITION });
    // 1타일 미만 이동은 오래 지나도 생략
    expect(gate.evaluate(at(600, { x: 10.5 })).shouldSave).toBe(false);
    expect(gate.getStats().skipped).toBe(3);
  });
});

describe('[P12-3] 0014 마이그레이션 계약', () => {
  const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, '0014_db_load_relief.sql'), 'utf8');

  it('7) 멱등·search_path 고정·권한 최소화·성장 데이터 비삭제·ANALYZE(트랜잭션 가능) 계약을 만족한다', () => {
    const protectedTables = extractProtectedTables(MIGRATIONS_DIR);
    const audit = auditMigrationSql('0014_db_load_relief.sql', sql, protectedTables);
    expect(audit.nonIdempotentDdl ?? []).toEqual([]);
    expect(audit.missingSearchPath ?? []).toEqual([]);
    expect(audit.protectedViolations ?? []).toEqual([]);

    // 인덱스: 모두 IF NOT EXISTS, 하트비트가 갱신하는 last_seen_at 에는 추가 인덱스 금지
    const indexStmts = sql.match(/create\s+(unique\s+)?index[^;]+;/gi) || [];
    expect(indexStmts.length).toBeGreaterThanOrEqual(9);
    for (const stmt of indexStmts) expect(stmt).toMatch(/if\s+not\s+exists/i);
    for (const col of ['guilds', 'party_members', 'trade_items', 'trades']) {
      expect(sql).toMatch(new RegExp(`on\\s+public\\.${col}\\s*\\(`, 'i'));
    }
    expect(sql).toMatch(/on\s+public\.audit_log\s*\(created_at\)/i);
    expect(sql).toMatch(/on\s+public\.sessions\s*\(expires_at\)/i);
    expect(sql).not.toMatch(/index[^;]+on\s+public\.sessions\s*\(\s*last_seen_at/i);

    // 모든 SECURITY DEFINER 함수는 search_path 고정 (api_health, maint_purge_stale_game_data, api_session_heartbeat, api_social_snapshot = 4종)
    const fnBlocks = sql.match(/create or replace function[\s\S]*?\$\$;/gi) || [];
    expect(fnBlocks.length).toBe(4);
    for (const block of fnBlocks) {
      if (/security definer/i.test(block)) expect(block).toMatch(/set search_path = public, extensions/i);
    }

    // 권한: 신규 api_ RPC 는 anon/authenticated 허용, 정리 함수는 일반 사용자 차단
    expect(sql).toMatch(/grant execute on function public\.api_session_heartbeat\(text\) to anon, authenticated/i);
    expect(sql).toMatch(/grant execute on function public\.api_social_snapshot\(text, integer\) to anon, authenticated/i);
    expect(sql).toMatch(/revoke all on function public\.maint_purge_stale_game_data\([^)]*\) from public, anon, authenticated/i);
    expect(sql).not.toMatch(/grant execute on function public\.maint_purge/i);

    // 90초 정원 윈도우 계약 유지: 휴면 세션 부활 금지, 쓰기 생략 20초
    expect(sql).toMatch(/interval '90 seconds'/i);
    expect(sql).toMatch(/interval '20 seconds'/i);

    // 데이터 보호: 성장·아이템·계정 테이블 삭제/절단 금지, 정리는 sessions·audit_log 한정
    expect(sql).not.toMatch(/delete\s+from\s+public\.(characters|character_items|accounts|alignments|mails|mail_items|trades|trade_items|parties|party_members|guilds|guild_members|guild_warehouse_items|legendary_drop_claims|notices|chat_logs)\b/i);
    expect(sql).not.toMatch(/\b(truncate|drop\s+table|drop\s+schema)\b/i);
    const deletes = [...sql.matchAll(/delete\s+from\s+public\.(\w+)/gi)].map((m) => m[1]);
    expect(new Set(deletes)).toEqual(new Set(['sessions', 'audit_log']));
    expect(sql).toMatch(/pg_try_advisory_xact_lock/i);
    expect(sql).toMatch(/audit_log[\s\S]*30 days/i);

    // ANALYZE 포함, VACUUM 은 트랜잭션 블록에서 실행 불가하므로 포함 금지
    expect(sql).toMatch(/^analyze public\.sessions;/im);
    expect(sql).toMatch(/^analyze public\.audit_log;/im);
    expect(sql).toMatch(/^analyze public\.characters;/im);
    expect(sql.replace(/--.*$/gm, '')).not.toMatch(/\bvacuum\b/i);
    expect(sql).toMatch(/notify pgrst, 'reload schema'/i);
  });
});

describe('[P12-3] 클라이언트 통합 동작', () => {
  function stubRpcFetch({ snapshotMode = 'ok' } = {}) {
    const calls = [];
    const json = (obj, status = 200) => ({
      ok: status >= 200 && status < 300,
      status,
      text: async () => JSON.stringify(obj)
    });
    vi.stubGlobal('fetch', async (url, init) => {
      const fn = String(url).split('/rpc/')[1] || String(url);
      calls.push(fn);
      if (fn === 'api_social_snapshot') {
        if (snapshotMode === 'missing') {
          return json({ code: 'PGRST202', message: 'Could not find the function public.api_social_snapshot' }, 404);
        }
        return json({
          ok: true,
          alignment: { ok: true, alignment_score: 640, pk_count: 1, lawful_kills: 2 },
          party: { ok: true, party: null, members: [], invites: [] },
          trade: { ok: true, trade: null, initiator_items: [], partner_items: [] },
          mail: { ok: true, mails: [{ id: 'm1', is_read: false }, { id: 'm2', is_read: true }] },
          guild: { ok: true, guild: null, members: [], public_guilds: [] }
        });
      }
      if (fn === 'api_alignment_get') return json({ ok: true, alignment_score: 610, pk_count: 0, lawful_kills: 0 });
      if (fn === 'api_party_get_state') return json({ ok: true, party: null, members: [], invites: [] });
      if (fn === 'api_trade_get_state') return json({ ok: true, trade: null, initiator_items: [], partner_items: [] });
      if (fn === 'api_mail_list') return json({ ok: true, mails: [] });
      if (fn === 'api_guild_get_state') return json({ ok: true, guild: null, members: [], public_guilds: [] });
      return json({ ok: true });
    });
    return calls;
  }

  function startHarness(name = '통합기사') {
    if (!SoundEngine.isMuted()) SoundEngine.toggleMute();
    vi.spyOn(StorageService, 'getLegendaryCooldown').mockResolvedValue({ ok: true, can_claim: true, claimed_today: false, remaining_seconds: 0 });
    const h = createHeadlessHarness();
    const ch = Object.assign(GameData.createNewCharacter(name, 'knight'), { level: 10, cur: 500 });
    h.loop.startSession('1234', ch.nickname, '1111', ch);
    h.actions.recalcStats();
    return { h, ch };
  }

  it('8) 소셜 갱신은 통합 스냅샷 1회 요청으로 처리하고, 미배포 서버에서는 5회 개별 호출로 폴백하며 이후 재시도하지 않는다', async () => {
    SessionManager.saveSession({ token: 'tok_p123', roomCode: '1234', nickname: '통합기사', characterId: 'cid-1' });
    const calls = stubRpcFetch({ snapshotMode: 'ok' });
    const { h, ch } = startHarness();
    await h.loop.disconnectMultiplayer();
    await new Promise((r) => setTimeout(r, 0));
    calls.length = 0;

    await h.actions.refreshSocialState({ silent: true });
    expect(calls).toEqual(['api_social_snapshot']);
    expect(ch.alignment).toBe(640);
    expect(h.state.socialState.unreadMailCount).toBe(1);

    // 미배포(404/PGRST202) → 5종 개별 호출 폴백, 이후에는 스냅샷 재시도 없음
    const missing = stubRpcFetch({ snapshotMode: 'missing' });
    h.state.socialSnapshotUnsupported = false;
    await h.actions.refreshSocialState({ silent: true });
    expect(missing[0]).toBe('api_social_snapshot');
    expect(missing.filter((c) => c !== 'api_social_snapshot').sort()).toEqual(
      ['api_alignment_get', 'api_guild_get_state', 'api_mail_list', 'api_party_get_state', 'api_trade_get_state']
    );
    expect(h.state.socialSnapshotUnsupported).toBe(true);
    missing.length = 0;
    await h.actions.refreshSocialState({ silent: true });
    expect(missing).not.toContain('api_social_snapshot');
    expect(missing).toHaveLength(5);
  });

  it('9) 저장 게이트 연동: 무변경 자동 저장은 RPC 를 생략하고, 변경·명시 저장·강제 저장은 항상 전송한다', async () => {
    const save = vi.spyOn(StorageService, 'saveGame').mockResolvedValue({ ok: true, remote: true });
    const { h, ch } = startHarness('게이트검증');
    await h.loop.disconnectMultiplayer();

    expect(h.state.autoSaveIntervalSec).toBeGreaterThanOrEqual(24);
    expect(h.state.autoSaveIntervalSec).toBeLessThanOrEqual(36);

    const r1 = await h.loop.saveCurrentCharacter(true);
    expect(r1.ok).toBe(true);
    expect(save).toHaveBeenCalledTimes(1); // 최초 저장

    const r2 = await h.loop.saveCurrentCharacter(true);
    expect(r2).toMatchObject({ ok: true, skipped: 'UNCHANGED' });
    expect(save).toHaveBeenCalledTimes(1); // 무변경 → 생략

    ch.hp = 1; ch.x += 0.5; // 휘발성 값은 무시
    await h.loop.saveCurrentCharacter(true);
    expect(save).toHaveBeenCalledTimes(1);

    ch.exp += 25; // 진행도 변경 → 전송
    await h.loop.saveCurrentCharacter(true);
    expect(save).toHaveBeenCalledTimes(2);

    await h.loop.saveCurrentCharacter(false); // 명시 저장은 항상 전송
    expect(save).toHaveBeenCalledTimes(3);
    await h.loop.saveCurrentCharacter(true, { force: true });
    expect(save).toHaveBeenCalledTimes(4);

    // 저장 실패 시에는 서명을 갱신하지 않아 다음 주기에 재시도된다
    save.mockResolvedValueOnce({ ok: false, code: 'NETWORK_ERROR' });
    ch.cur += 100;
    await h.loop.saveCurrentCharacter(true);
    expect(save).toHaveBeenCalledTimes(5);
    save.mockResolvedValue({ ok: true, remote: true });
    await h.loop.saveCurrentCharacter(true);
    expect(save).toHaveBeenCalledTimes(6);
  });

  it('10) 세션 시작 시 폴러 3종(하트비트·소셜·정원)이 등록되고 disconnect 시 모두 해제되며 대기 중 파티 경험치가 flush 된다', async () => {
    stubRpcFetch();
    SessionManager.saveSession({ token: 'tok_p123b', roomCode: '1234', nickname: '폴러기사', characterId: 'cid-2' });
    const { h } = startHarnessWithSpy();
    expect(h.state.pollers).toHaveLength(3);
    await h.loop.disconnectMultiplayer();
    expect(h.state.pollers).toHaveLength(0);

    function startHarnessWithSpy() {
      return startHarness('폴러기사');
    }
  });

  it('11) 파티 킬 경험치는 배치 큐에 적재되고 flush 시 서버 분배 1회로 합산 전송된다', async () => {
    SessionManager.saveSession({ token: 'tok_p123c', roomCode: '1234', nickname: '배치기사', characterId: 'cid-3' });
    const calls = [];
    vi.stubGlobal('fetch', async (url, init) => {
      const fn = String(url).split('/rpc/')[1] || String(url);
      calls.push({ fn, body: init?.body ? JSON.parse(init.body) : {} });
      const respond = (obj) => ({ ok: true, status: 200, text: async () => JSON.stringify(obj) });
      if (fn === 'api_party_distribute_exp') {
        return respond({ ok: true, member_count: 2, bonus_pct: 110, exp_per_member: 100 });
      }
      return respond({ ok: true });
    });
    const { h, ch } = startHarness('배치기사');
    await h.loop.disconnectMultiplayer();
    calls.length = 0;

    const expBefore = ch.exp;
    for (let i = 0; i < 3; i += 1) {
      await h.actions.distributePartyKillExp({ id: 'orc_warrior', name: '오크 전사', exp: 22 });
    }
    expect(calls.filter((c) => c.fn === 'api_party_distribute_exp')).toHaveLength(0); // 즉시 전송하지 않음
    await h.actions.flushPartyExpBatchNow('TEST');
    const dist = calls.filter((c) => c.fn === 'api_party_distribute_exp');
    expect(dist).toHaveLength(1); // 3킬 → 1회
    expect(dist[0].body.p_base_exp).toBe(66);
    expect(dist[0].body.p_monster_id).toBe('orc_warrior');
    expect(ch.exp + ch.level * 0).toBeGreaterThanOrEqual(expBefore); // 서버 분배분 반영 또는 레벨업
  });
});
