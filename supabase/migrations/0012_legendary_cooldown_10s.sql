-- ============================================================================
-- 0012_legendary_cooldown_10s.sql
-- 발트라 연대기 Hotfix 3: 전설 아이템 드랍 제한시간 10초 일시 완화
-- - 기존 운영값: 계정당 UTC 1일 1회 (86400초 / uq_legendary_drop_claims_user_day)
-- - 변경 내용: interval '10 seconds' 기반 슬라이딩 쿨다운 + pg_advisory_xact_lock 원자성 보장
-- - 재실행 가능한 멱등(Idempotent) SQL, 타 앱 공유 테이블 일절 미수정
-- ============================================================================

-- 1) 기존 일자 단위 유니크 제약 해제 (claim_day 컬럼은 복구 용이성을 위해 유지)
alter table public.legendary_drop_claims
  drop constraint if exists uq_legendary_drop_claims_user_day;

create index if not exists idx_legendary_drop_claims_user_claimed_at
  on public.legendary_drop_claims (user_id, claimed_at desc);

-- 2) api_health 스키마 버전 갱신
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
    'schema_version', '0012_legendary_cooldown_10s'
  );
end;
$$;

-- 3) 서버 권위 전설 드롭 쿨다운 조회 RPC (일시 10초 쿨다운; 기존: UTC 1일 1회)
create or replace function public.api_get_legendary_cooldown(
  p_token text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_clean_token text := nullif(trim(coalesce(p_token, '')), '');
  v_token_hash text;
  v_char record;
  v_user_id uuid;
  v_now timestamptz := now();
  v_cooldown constant interval := interval '10 seconds'; -- previous: UTC 1 day (86400s)
  v_cooldown_sec constant int := 10; -- previous: 86400
  v_recent_claim record;
  v_next_reset timestamptz;
  v_secs_to_reset int;
begin
  if v_clean_token is not null then
    v_token_hash := encode(digest(convert_to(v_clean_token, 'UTF8'), 'sha256'), 'hex');
    select c.id, c.account_id
      into v_char
      from public.sessions s
      join public.characters c on c.id = s.character_id
     where s.token_hash = v_token_hash
       and s.expires_at > v_now
       and c.deleted_at is null
     limit 1;

    if not found then
      return jsonb_build_object(
        'ok', false,
        'code', 'INVALID_SESSION',
        'error', 'Invalid or expired session token'
      );
    end if;

    v_user_id := coalesce(v_char.account_id, v_char.id);
  else
    v_user_id := (select auth.uid());
    if v_user_id is null then
      return jsonb_build_object(
        'ok', false,
        'code', 'AUTH_REQUIRED',
        'error', 'Authentication required'
      );
    end if;
  end if;

  select ldc.item_id, ldc.claimed_at
    into v_recent_claim
    from public.legendary_drop_claims ldc
   where ldc.user_id = v_user_id
     and ldc.claimed_at > (v_now - v_cooldown)
   order by ldc.claimed_at desc
   limit 1;

  if found then
    v_next_reset := v_recent_claim.claimed_at + v_cooldown;
    v_secs_to_reset := greatest(
      1,
      least(v_cooldown_sec, ceil(extract(epoch from (v_next_reset - v_now)))::int)
    );
    return jsonb_build_object(
      'ok', true,
      'can_claim', false,
      'claimed_today', true,
      'last_item_id', v_recent_claim.item_id,
      'last_claimed_at', v_recent_claim.claimed_at,
      'next_reset_at', v_next_reset,
      'remaining_seconds', v_secs_to_reset
    );
  end if;

  return jsonb_build_object(
    'ok', true,
    'can_claim', true,
    'claimed_today', false,
    'last_item_id', null,
    'last_claimed_at', null,
    'next_reset_at', null,
    'remaining_seconds', 0
  );
end;
$$;

-- 4) 서버 권위 전설 드롭 원자적 획득 승인·차단 RPC (10초 쿨다운 + advisory xact lock)
create or replace function public.api_claim_legendary_drop(
  p_item_id text,
  p_monster_id text default null,
  p_token text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_clean_token text := nullif(trim(coalesce(p_token, '')), '');
  v_token_hash text;
  v_item_id text := trim(coalesce(p_item_id, ''));
  v_monster_id text := nullif(trim(coalesce(p_monster_id, '')), '');
  v_char record;
  v_user_id uuid;
  v_account_id uuid := null;
  v_character_id uuid := null;
  v_now timestamptz := now();
  v_today date := (v_now at time zone 'UTC')::date;
  v_cooldown constant interval := interval '10 seconds'; -- previous: UTC 1 day (86400s)
  v_cooldown_sec constant int := 10; -- previous: 86400
  v_existing record;
  v_inserted record;
  v_next_reset timestamptz;
  v_secs_to_reset int;
begin
  if v_clean_token is not null then
    v_token_hash := encode(digest(convert_to(v_clean_token, 'UTF8'), 'sha256'), 'hex');
    select c.id, c.account_id
      into v_char
      from public.sessions s
      join public.characters c on c.id = s.character_id
     where s.token_hash = v_token_hash
       and s.expires_at > v_now
       and c.deleted_at is null
     limit 1;

    if not found then
      return jsonb_build_object(
        'ok', false,
        'allowed', false,
        'can_claim', false,
        'code', 'INVALID_SESSION',
        'error', 'Invalid or expired session token'
      );
    end if;

    v_user_id := coalesce(v_char.account_id, v_char.id);
    v_account_id := v_char.account_id;
    v_character_id := v_char.id;
  else
    v_user_id := (select auth.uid());
    if v_user_id is null then
      return jsonb_build_object(
        'ok', false,
        'allowed', false,
        'can_claim', false,
        'code', 'AUTH_REQUIRED',
        'error', 'Authentication required'
      );
    end if;
  end if;

  if v_item_id = '' or char_length(v_item_id) > 64 or v_item_id !~ '^[a-z0-9_]+$' then
    return jsonb_build_object(
      'ok', false,
      'allowed', false,
      'can_claim', false,
      'code', 'INVALID_ITEM_ID',
      'error', 'Valid item_id is required'
    );
  end if;

  -- 동일 계정 동시 요청 직렬화로 10초 내 1회만 원자적 승인 보장
  perform pg_advisory_xact_lock(hashtext('legendary_claim:' || v_user_id::text));

  select ldc.item_id, ldc.claimed_at
    into v_existing
    from public.legendary_drop_claims ldc
   where ldc.user_id = v_user_id
     and ldc.claimed_at > (v_now - v_cooldown)
   order by ldc.claimed_at desc
   limit 1;

  if found then
    v_next_reset := v_existing.claimed_at + v_cooldown;
    v_secs_to_reset := greatest(
      1,
      least(v_cooldown_sec, ceil(extract(epoch from (v_next_reset - v_now)))::int)
    );
    return jsonb_build_object(
      'ok', true,
      'allowed', false,
      'can_claim', false,
      'claimed_today', true,
      'reason', 'DAILY_CAP_REACHED',
      'last_item_id', v_existing.item_id,
      'last_claimed_at', v_existing.claimed_at,
      'next_reset_at', v_next_reset,
      'remaining_seconds', v_secs_to_reset
    );
  end if;

  insert into public.legendary_drop_claims (
    user_id,
    account_id,
    character_id,
    item_id,
    monster_id,
    claim_day,
    claimed_at
  )
  values (
    v_user_id,
    v_account_id,
    v_character_id,
    v_item_id,
    v_monster_id,
    v_today,
    v_now
  )
  returning id, item_id, claimed_at
    into v_inserted;

  v_next_reset := v_inserted.claimed_at + v_cooldown;
  v_secs_to_reset := v_cooldown_sec;

  insert into public.audit_log (rpc_name, actor_character_id, payload, ok)
  values (
    'api_claim_legendary_drop',
    v_character_id,
    jsonb_build_object(
      'user_id', v_user_id,
      'item_id', v_item_id,
      'monster_id', v_monster_id,
      'claim_day', v_today,
      'cooldown_seconds', v_cooldown_sec
    ),
    true
  );

  return jsonb_build_object(
    'ok', true,
    'allowed', true,
    'can_claim', false,
    'claimed_today', true,
    'item_id', v_inserted.item_id,
    'claimed_at', v_inserted.claimed_at,
    'next_reset_at', v_next_reset,
    'remaining_seconds', v_secs_to_reset
  );
end;
$$;

-- 5) 실행 권한 유지 (PUBLIC 회수 후 anon/authenticated 부여)
revoke all on function public.api_health() from public;
revoke all on function public.api_get_legendary_cooldown(text) from public;
revoke all on function public.api_claim_legendary_drop(text, text, text) from public;

grant execute on function public.api_health() to anon, authenticated;
grant execute on function public.api_get_legendary_cooldown(text) to anon, authenticated;
grant execute on function public.api_claim_legendary_drop(text, text, text) to anon, authenticated;
