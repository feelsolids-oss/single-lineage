-- ============================================================================
-- 0014_db_load_relief.sql
-- 발트라 연대기 Stage 12 (P12-3): 20인 동시접속 무료 티어 DB 부하 완화
-- - 재실행 가능한 100% 멱등(Idempotent) SQL (2회 연속 실행 시 오류 0건)
-- - 모든 SECURITY DEFINER 함수는 SET search_path = public, extensions 고정
-- - characters / character_items 등 유저 성장·아이템 데이터는 절대 삭제하지 않음
--   (정리 대상: 만료·방치된 sessions 행, 보관 주기를 넘긴 audit_log 행 뿐)
-- - GOWON 공유 프로젝트 내 타 앱 보호 테이블(8종)은 절대 건드리지 않음:
--   gowon_accounts, gowon_rankings, gowon_lounge_chats, gowon_monthly_entries,
--   gowon_monthly_claims, gowon_attendance_claims, user_coupons, eosa_players
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1) 인덱스 보강
--    · 만료/보관 정리(범위 삭제)가 풀스캔 없이 인덱스를 타도록 sessions/audit_log 범위 인덱스
--    · Performance Advisor 가 지적한 미커버 외래키 6종
--    ※ sessions.last_seen_at 에는 인덱스를 추가하지 않는다(하트비트 UPDATE 가 HOT 갱신을
--      깨뜨려 쓰기 비용이 늘어나므로 0013 의 기존 2종만 유지).
-- ----------------------------------------------------------------------------
create index if not exists idx_audit_log_created_at
  on public.audit_log (created_at);

create index if not exists idx_audit_log_routine_ok_created
  on public.audit_log (created_at)
  where ok and rpc_name in ('api_save_progress', 'api_party_distribute_exp');

create index if not exists idx_sessions_expires_at
  on public.sessions (expires_at);

create index if not exists idx_guilds_master_character_id
  on public.guilds (master_character_id);

create index if not exists idx_party_members_invited_by
  on public.party_members (invited_by);

create index if not exists idx_trade_items_from_character_id
  on public.trade_items (from_character_id);

create index if not exists idx_trade_items_item_row_id
  on public.trade_items (item_row_id);

create index if not exists idx_trades_a_character_id
  on public.trades (a_character_id);

create index if not exists idx_trades_b_character_id
  on public.trades (b_character_id);

-- ----------------------------------------------------------------------------
-- 2) api_health: 스키마 버전 0014 및 권장 하트비트 주기 노출
-- ----------------------------------------------------------------------------
create or replace function public.api_health()
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
begin
  return jsonb_build_object(
    'ok', true,
    'db_time', now(),
    'schema_version', '0014_db_load_relief',
    'max_players', 20,
    'active_session_ttl_sec', 90,
    'heartbeat_interval_sec', 25
  );
end;
$$;

-- ----------------------------------------------------------------------------
-- 3) maint_purge_stale_game_data: 만료·방치 데이터 안전 정리 (배치 상한, 동시 실행 방지)
--    - sessions : 만료됨 또는 24시간 이상 유휴 / 검증 전용 방(vfy_*) 1시간 이상 유휴
--    - audit_log: 고빈도 정상 기록(api_save_progress, api_party_distribute_exp) 3일,
--                 그 외 30일 (ops/backup.md 보관 정책)
--    - characters 및 모든 성장/아이템 테이블은 건드리지 않는다.
--    ※ 일반 사용자(anon/authenticated) 직접 호출 불가 — 하트비트 RPC 내부에서만 낮은 확률로 실행
-- ----------------------------------------------------------------------------
create or replace function public.maint_purge_stale_game_data(
  p_session_idle interval default interval '24 hours',
  p_verify_session_idle interval default interval '1 hour',
  p_routine_audit_keep interval default interval '3 days',
  p_audit_keep interval default interval '30 days',
  p_batch integer default 500
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_now timestamptz := now();
  v_batch int := least(greatest(coalesce(p_batch, 500), 1), 5000);
  v_sessions int := 0;
  v_verify_sessions int := 0;
  v_routine_audit int := 0;
  v_old_audit int := 0;
begin
  if not pg_try_advisory_xact_lock(hashtextextended('valtra_maint_purge_stale_game_data', 0)) then
    return jsonb_build_object('ok', true, 'skipped', 'LOCKED');
  end if;

  with doomed as (
    select s.token_hash
      from public.sessions s
     where s.expires_at <= v_now
        or s.last_seen_at < (v_now - p_session_idle)
     order by s.last_seen_at asc
     limit v_batch
  )
  delete from public.sessions s
   using doomed d
   where s.token_hash = d.token_hash;
  get diagnostics v_sessions = row_count;

  with doomed as (
    select s.token_hash
      from public.sessions s
      join public.characters c on c.id = s.character_id
     where c.room_code like 'vfy\_%' escape '\'
       and s.last_seen_at < (v_now - p_verify_session_idle)
     limit v_batch
  )
  delete from public.sessions s
   using doomed d
   where s.token_hash = d.token_hash;
  get diagnostics v_verify_sessions = row_count;

  with doomed as (
    select a.id
      from public.audit_log a
     where a.ok
       and a.rpc_name in ('api_save_progress', 'api_party_distribute_exp')
       and a.created_at < (v_now - p_routine_audit_keep)
     limit v_batch
  )
  delete from public.audit_log a
   using doomed d
   where a.id = d.id;
  get diagnostics v_routine_audit = row_count;

  with doomed as (
    select a.id
      from public.audit_log a
     where a.created_at < (v_now - p_audit_keep)
     limit v_batch
  )
  delete from public.audit_log a
   using doomed d
   where a.id = d.id;
  get diagnostics v_old_audit = row_count;

  return jsonb_build_object(
    'ok', true,
    'purged_sessions', v_sessions,
    'purged_verify_sessions', v_verify_sessions,
    'purged_routine_audit', v_routine_audit,
    'purged_old_audit', v_old_audit
  );
end;
$$;

-- ----------------------------------------------------------------------------
-- 4) api_session_heartbeat: 90초 활성 세션 유지 전용 초경량 RPC
--    - 소셜 폴링 주기를 늘려도 정원(20인) 슬롯이 유지되도록 25초 주기로 호출
--    - 마지막 갱신 후 20초 이내면 쓰기를 생략(데드 튜플·WAL 최소화)
--    - 90초를 넘겨 휴면된 세션은 되살리지 않음(0013 유령 세션 정원 우회 차단 계약 유지)
-- ----------------------------------------------------------------------------
create or replace function public.api_session_heartbeat(
  p_session_token text
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_token text := trim(coalesce(p_session_token, ''));
  v_token_hash text;
  v_now timestamptz := now();
  v_sess record;
  v_active boolean := false;
  v_touched boolean := false;
begin
  if v_token = '' then
    return jsonb_build_object('ok', false, 'code', 'INVALID_SESSION', 'error', 'Invalid or expired session token');
  end if;

  v_token_hash := encode(extensions.digest(convert_to(v_token, 'UTF8'), 'sha256'), 'hex');

  select s.character_id, s.last_seen_at
    into v_sess
    from public.sessions s
    join public.characters c on c.id = s.character_id
   where s.token_hash = v_token_hash
     and s.expires_at > v_now
     and c.deleted_at is null
   limit 1;

  if not found then
    return jsonb_build_object('ok', false, 'code', 'INVALID_SESSION', 'error', 'Invalid or expired session token');
  end if;

  v_active := v_sess.last_seen_at >= (v_now - interval '90 seconds');

  if v_active and v_sess.last_seen_at < (v_now - interval '20 seconds') then
    update public.sessions
       set last_seen_at = v_now
     where token_hash = v_token_hash;

    update public.characters
       set last_seen_at = v_now
     where id = v_sess.character_id
       and last_seen_at < (v_now - interval '20 seconds');

    v_touched := true;
  end if;

  -- 크론 없이도 만료 데이터가 쌓이지 않도록 낮은 확률(약 2%)로 배치 정리 실행
  if random() < 0.02 then
    perform public.maint_purge_stale_game_data();
  end if;

  return jsonb_build_object(
    'ok', true,
    'active', v_active,
    'touched', v_touched,
    'server_time', v_now,
    'active_window_sec', 90
  );
end;
$$;

-- ----------------------------------------------------------------------------
-- 5) api_social_snapshot: 소셜 5종 조회(성향·파티·거래·우편·결의단)를 1회 호출로 통합
--    - 각 하위 RPC 의 응답 객체를 변경 없이 그대로 담아 클라이언트 해석 계약을 유지
--    - 파티 상태 조회가 세션 검증 및 90초 윈도우 하트비트를 함께 수행
-- ----------------------------------------------------------------------------
create or replace function public.api_social_snapshot(
  p_session_token text,
  p_mail_limit integer default 30
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_token text := trim(coalesce(p_session_token, ''));
  v_lim int := least(greatest(coalesce(p_mail_limit, 30), 1), 100);
  v_party jsonb;
  v_align jsonb;
  v_trade jsonb;
  v_mail jsonb;
  v_guild jsonb;
begin
  if v_token = '' then
    return jsonb_build_object('ok', false, 'code', 'INVALID_SESSION', 'error', 'Invalid or expired session token');
  end if;

  v_party := public.api_party_get_state(v_token);
  if coalesce(v_party ->> 'code', '') = 'INVALID_SESSION' then
    return v_party;
  end if;

  v_align := public.api_alignment_get(v_token, null);
  v_trade := public.api_trade_get_state(v_token, null);
  v_mail := public.api_mail_list(v_token, 'inbox', v_lim);
  v_guild := public.api_guild_get_state(v_token, null);

  return jsonb_build_object(
    'ok', true,
    'alignment', v_align,
    'party', v_party,
    'trade', v_trade,
    'mail', v_mail,
    'guild', v_guild,
    'server_time', now()
  );
end;
$$;

-- ----------------------------------------------------------------------------
-- 6) 함수 실행 권한 정리
--    - 신규 api_ RPC 2종: PUBLIC 회수 후 anon, authenticated 에만 GRANT EXECUTE
--    - 정리 함수: 일반 사용자 직접 호출 금지 (SECURITY DEFINER 하트비트 내부에서만 실행)
-- ----------------------------------------------------------------------------
revoke all on function public.api_health() from public;
revoke all on function public.api_session_heartbeat(text) from public;
revoke all on function public.api_social_snapshot(text, integer) from public;
revoke all on function public.maint_purge_stale_game_data(interval, interval, interval, interval, integer) from public, anon, authenticated;

grant execute on function public.api_health() to anon, authenticated;
grant execute on function public.api_session_heartbeat(text) to anon, authenticated;
grant execute on function public.api_social_snapshot(text, integer) to anon, authenticated;

-- ----------------------------------------------------------------------------
-- 7) 최초 1회 만료·방치 데이터 정리 (배치 500행 × 최대 20회, 재실행해도 안전)
-- ----------------------------------------------------------------------------
do $$
declare
  v_round int;
  v_res jsonb;
begin
  for v_round in 1..20 loop
    v_res := public.maint_purge_stale_game_data();
    exit when coalesce((v_res ->> 'purged_sessions')::int, 0)
            + coalesce((v_res ->> 'purged_verify_sessions')::int, 0)
            + coalesce((v_res ->> 'purged_routine_audit')::int, 0)
            + coalesce((v_res ->> 'purged_old_audit')::int, 0) = 0;
  end loop;
end;
$$;

-- ----------------------------------------------------------------------------
-- 8) 신규 인덱스 직후 플래너 통계 즉시 갱신 (ANALYZE 는 트랜잭션 블록 안에서 실행 가능, VACUUM 은 불가)
-- ----------------------------------------------------------------------------
analyze public.sessions;
analyze public.audit_log;
analyze public.characters;
analyze public.character_items;
analyze public.trades;
analyze public.trade_items;
analyze public.guilds;
analyze public.party_members;

-- ----------------------------------------------------------------------------
-- 9) PostgREST 스키마 캐시 즉시 리로드
-- ----------------------------------------------------------------------------
notify pgrst, 'reload schema';
