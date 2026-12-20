-- ============================================================================
-- 0013_capacity_20_and_ranking.sql
-- 발트라 연대기 Stage 9 (P9-1): 90초 활성 세션 기반 월드 동시접속 20인 제한 및 랭킹 20위 확장
-- - 재실행 가능한 100% 멱등(Idempotent) SQL (2회 연속 실행 시 오류 0건)
-- - 모든 SECURITY DEFINER 함수는 SET search_path = public, extensions 고정
-- - GOWON 공유 프로젝트 내 타 앱 보호 테이블(8종)은 절대 건드리지 않음:
--   gowon_accounts, gowon_rankings, gowon_lounge_chats, gowon_monthly_entries,
--   gowon_monthly_claims, gowon_attendance_claims, user_coupons, eosa_players
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1) sessions / characters 의 last_seen_at 컬럼 및 인덱스 멱등 보강
--    (최초 추가 시 과거 비활성 세션이 90초 활성으로 오인되지 않도록 issued_at/updated_at 기준 초기화)
-- ----------------------------------------------------------------------------
do $$
begin
  if not exists (
    select 1
      from information_schema.columns
     where table_schema = 'public'
       and table_name = 'sessions'
       and column_name = 'last_seen_at'
  ) then
    alter table public.sessions
      add column last_seen_at timestamptz;

    update public.sessions
       set last_seen_at = coalesce(issued_at, now() - interval '1 hour')
     where last_seen_at is null;

    alter table public.sessions
      alter column last_seen_at set default now(),
      alter column last_seen_at set not null;
  end if;

  if not exists (
    select 1
      from information_schema.columns
     where table_schema = 'public'
       and table_name = 'characters'
       and column_name = 'last_seen_at'
  ) then
    alter table public.characters
      add column last_seen_at timestamptz;

    update public.characters
       set last_seen_at = coalesce(updated_at, created_at, now() - interval '1 hour')
     where last_seen_at is null;

    alter table public.characters
      alter column last_seen_at set default now(),
      alter column last_seen_at set not null;
  end if;
end;
$$;

alter table public.sessions
  add column if not exists last_seen_at timestamptz not null default now();

alter table public.characters
  add column if not exists last_seen_at timestamptz not null default now();

create index if not exists idx_sessions_last_seen_at
  on public.sessions (last_seen_at desc);

create index if not exists idx_sessions_character_last_seen_at
  on public.sessions (character_id, last_seen_at desc);

create index if not exists idx_characters_room_last_seen_at
  on public.characters (room_code, last_seen_at desc)
  where deleted_at is null;

-- 진행도 저장(api_save_progress 등)으로 캐릭터 상태가 정상 갱신될 때 활성 세션 last_seen_at 자동 연장
-- (PIN 오입력 실패 카운트 증가 시에는 비활성 세션을 깨우지 않음)
create or replace function public.trg_refresh_active_session_seen()
returns trigger
language plpgsql
set search_path = public, extensions
as $$
declare
  v_now timestamptz := now();
begin
  if coalesce(new.failed_attempts, 0) > coalesce(old.failed_attempts, 0) then
    return new;
  end if;

  if new.updated_at is distinct from old.updated_at then
    new.last_seen_at := v_now;
    update public.sessions
       set last_seen_at = v_now
     where character_id = new.id
       and expires_at > v_now
       and last_seen_at >= (v_now - interval '90 seconds');
  end if;

  return new;
end;
$$;

revoke all on function public.trg_refresh_active_session_seen() from public, anon, authenticated;

drop trigger if exists trg_characters_refresh_session_seen on public.characters;
create trigger trg_characters_refresh_session_seen
  before update on public.characters
  for each row
  execute function public.trg_refresh_active_session_seen();

-- ----------------------------------------------------------------------------
-- 2) api_health: 스키마 버전 0013 및 정원·활성 세션 기준 메타 노출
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
    'schema_version', '0013_capacity_20_and_ranking',
    'max_players', 20,
    'active_session_ttl_sec', 90
  );
end;
$$;

-- ----------------------------------------------------------------------------
-- 3) api_room_summary: 90초 이내 활성 동시접속 인원(active_count) 및 최대 20인 정원 반환
-- ----------------------------------------------------------------------------
create or replace function public.api_room_summary(
  p_room text,
  p_name text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_room text := trim(coalesce(p_room, ''));
  v_name text := nullif(trim(coalesce(p_name, '')), '');
  v_now timestamptz := now();
  v_registered_count int := 0;
  v_active_count int := 0;
  v_existing jsonb := null;
begin
  if char_length(v_room) < 2 or char_length(v_room) > 16 then
    return jsonb_build_object('ok', false, 'code', 'INVALID_ROOM');
  end if;

  select count(*)::int
    into v_registered_count
    from public.characters c
   where c.room_code = v_room
     and c.deleted_at is null;

  select count(distinct s.character_id)::int
    into v_active_count
    from public.sessions s
    join public.characters c on c.id = s.character_id
   where c.room_code = v_room
     and c.deleted_at is null
     and s.expires_at > v_now
     and s.last_seen_at >= (v_now - interval '90 seconds');

  if v_name is not null then
    select jsonb_build_object(
             'name', c.name,
             'level', c.level,
             'class_id', c.class_id
           )
      into v_existing
      from public.characters c
     where c.room_code = v_room
       and lower(c.name) = lower(v_name)
       and c.deleted_at is null
     limit 1;
  end if;

  return jsonb_build_object(
    'ok', true,
    'room_code', v_room,
    'active_count', v_active_count,
    'registered_count', v_registered_count,
    'max_players', 20,
    'active_window_sec', 90,
    'existing', v_existing
  );
end;
$$;

-- ----------------------------------------------------------------------------
-- 4) api_create_character: 90초 활성 세션 20명 이상 시 21번째 신규 진입 ROOM_FULL 차단
-- ----------------------------------------------------------------------------
create or replace function public.api_create_character(
  p_room text,
  p_name text,
  p_class text,
  p_pin text
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_room text := trim(coalesce(p_room, ''));
  v_name text := trim(coalesce(p_name, ''));
  v_class text := trim(coalesce(p_class, ''));
  v_pin text := trim(coalesce(p_pin, ''));
  v_now timestamptz := now();
  v_active_count int := 0;
  v_account_id uuid;
  v_char_id uuid;
  v_token text;
  v_token_hash text;
  v_st record;
begin
  if char_length(v_room) < 2 or char_length(v_room) > 16 then
    return jsonb_build_object('ok', false, 'code', 'INVALID_ROOM');
  end if;

  if char_length(v_name) < 2 or char_length(v_name) > 10 then
    return jsonb_build_object('ok', false, 'code', 'INVALID_NAME');
  end if;

  if v_class not in ('knight', 'elf', 'wizard', 'dark') then
    return jsonb_build_object('ok', false, 'code', 'INVALID_CLASS');
  end if;

  if v_pin !~ '^\d{4}$' then
    return jsonb_build_object('ok', false, 'code', 'INVALID_PIN');
  end if;

  perform pg_advisory_xact_lock(hashtext('valtra_room_' || v_room));

  if exists (
    select 1
      from public.characters c
     where c.room_code = v_room
       and lower(c.name) = lower(v_name)
       and c.deleted_at is null
  ) then
    return jsonb_build_object('ok', false, 'code', 'NAME_TAKEN');
  end if;

  select count(distinct s.character_id)::int
    into v_active_count
    from public.sessions s
    join public.characters c on c.id = s.character_id
   where c.room_code = v_room
     and c.deleted_at is null
     and s.expires_at > v_now
     and s.last_seen_at >= (v_now - interval '90 seconds');

  if v_active_count >= 20 then
    return jsonb_build_object(
      'ok', false,
      'code', 'ROOM_FULL',
      'active_count', v_active_count,
      'max_players', 20,
      'error', '월드 동시접속 정원(20/20명)이 가득 찼습니다.'
    );
  end if;

  insert into public.accounts (anon_id, created_at, last_seen_at)
  values ('anon_' || encode(gen_random_bytes(16), 'hex'), v_now, v_now)
  returning id into v_account_id;

  insert into public.characters (
    account_id,
    room_code,
    name,
    class_id,
    level,
    exp,
    cur,
    warehouse_cur,
    stat_points,
    last_map,
    zone_id,
    last_x,
    last_y,
    hp,
    max_hp,
    power_score,
    pin_hash,
    created_at,
    updated_at,
    last_seen_at
  )
  values (
    v_account_id,
    v_room,
    v_name,
    v_class,
    1,
    0,
    5000,
    0,
    0,
    'whisper_isle',
    'whisper_isle',
    13,
    15,
    240,
    240,
    120,
    crypt(v_pin, gen_salt('bf')),
    v_now,
    v_now,
    v_now
  )
  returning id into v_char_id;

  insert into public.alignments (character_id, value, alignment_score, pk_count, lawful_kills)
  values (v_char_id, 500, 500, 0, 0)
  on conflict (character_id) do nothing;

  if v_class = 'knight' then
    insert into public.character_items (character_id, item_id, enhance, qty, equip_slot, equipped)
    values
      (v_char_id, 'wp_knight_1', 0, 1, 'weapon', true),
      (v_char_id, 'ar_helm_1',   0, 1, 'helm',   true),
      (v_char_id, 'ar_chain_1',  0, 1, 'armor',  true),
      (v_char_id, 'ar_shield_1', 0, 1, 'sub',    true);
  elsif v_class = 'elf' then
    insert into public.character_items (character_id, item_id, enhance, qty, equip_slot, equipped)
    values
      (v_char_id, 'wp_elf_1',    0, 1, 'weapon', true),
      (v_char_id, 'ar_elfcap_1', 0, 1, 'helm',   true),
      (v_char_id, 'ar_tunic_1',  0, 1, 'armor',  true),
      (v_char_id, 'ar_cloak_1',  0, 1, 'sub',    true);
  elsif v_class = 'wizard' then
    insert into public.character_items (character_id, item_id, enhance, qty, equip_slot, equipped)
    values
      (v_char_id, 'wp_wiz_1',    0, 1, 'weapon', true),
      (v_char_id, 'ar_hood_1',   0, 1, 'helm',   true),
      (v_char_id, 'ar_robe_1',   0, 1, 'armor',  true),
      (v_char_id, 'ar_mcloak_1', 0, 1, 'sub',    true);
  elsif v_class = 'dark' then
    insert into public.character_items (character_id, item_id, enhance, qty, equip_slot, equipped)
    values
      (v_char_id, 'wp_dark_1',    0, 1, 'weapon', true),
      (v_char_id, 'ar_mask_1',    0, 1, 'helm',   true),
      (v_char_id, 'ar_leather_1', 0, 1, 'armor',  true),
      (v_char_id, 'ar_boots_1',   0, 1, 'sub',    true);
  end if;

  select * into v_st from public.calc_character_combat_stats(v_char_id);
  update public.characters
     set max_hp = greatest(1, coalesce(v_st.max_hp, 240)),
         hp = greatest(1, coalesce(v_st.max_hp, 240))
   where id = v_char_id;

  v_token := encode(gen_random_bytes(24), 'hex');
  v_token_hash := encode(digest(convert_to(v_token, 'UTF8'), 'sha256'), 'hex');

  insert into public.sessions (token_hash, character_id, issued_at, expires_at, last_seen_at)
  values (v_token_hash, v_char_id, v_now, v_now + interval '30 days', v_now);

  insert into public.audit_log (rpc_name, actor_character_id, payload, ok)
  values (
    'api_create_character',
    v_char_id,
    jsonb_build_object(
      'room_code', v_room,
      'name', v_name,
      'class_id', v_class,
      'active_count_after', v_active_count + 1
    ),
    true
  );

  return jsonb_build_object(
    'ok', true,
    'character_id', v_char_id,
    'session_token', v_token,
    'active_count', v_active_count + 1,
    'max_players', 20
  );
end;
$$;

-- ----------------------------------------------------------------------------
-- 5) api_auth_character: 기존 활성 세션 재접속은 허용하되 21번째 신규 활성 진입은 ROOM_FULL 거부
-- ----------------------------------------------------------------------------
create or replace function public.api_auth_character(
  p_room text,
  p_name text,
  p_pin text
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_room text := trim(coalesce(p_room, ''));
  v_name text := trim(coalesce(p_name, ''));
  v_pin text := trim(coalesce(p_pin, ''));
  v_now timestamptz := now();
  v_char public.characters%rowtype;
  v_active_count int := 0;
  v_has_active_session boolean := false;
  v_new_attempts smallint;
  v_until timestamptz;
  v_retry_sec int;
  v_token text;
  v_token_hash text;
begin
  if v_room = '' or v_name = '' then
    return jsonb_build_object('ok', false, 'code', 'NO_CHARACTER');
  end if;

  perform pg_advisory_xact_lock(hashtext('valtra_room_' || v_room));

  select *
    into v_char
    from public.characters c
   where c.room_code = v_room
     and lower(c.name) = lower(v_name)
     and c.deleted_at is null
     for update;

  if not found then
    select count(distinct s.character_id)::int
      into v_active_count
      from public.sessions s
      join public.characters c on c.id = s.character_id
     where c.room_code = v_room
       and c.deleted_at is null
       and s.expires_at > v_now
       and s.last_seen_at >= (v_now - interval '90 seconds');

    if v_active_count >= 20 then
      return jsonb_build_object(
        'ok', false,
        'code', 'ROOM_FULL',
        'active_count', v_active_count,
        'max_players', 20,
        'error', '월드 동시접속 정원(20/20명)이 가득 찼습니다.'
      );
    end if;

    return jsonb_build_object('ok', false, 'code', 'NO_CHARACTER');
  end if;

  -- 현재 PIN 잠금 중인지 우선 확인
  if v_char.locked_until is not null and v_char.locked_until > v_now then
    v_retry_sec := greatest(1, ceil(extract(epoch from (v_char.locked_until - v_now)))::int);
    return jsonb_build_object(
      'ok', false,
      'code', 'LOCKED',
      'until', v_char.locked_until,
      'retry_after_sec', v_retry_sec
    );
  end if;

  if v_char.failed_attempts >= 5 then
    v_char.failed_attempts := 0;
  end if;

  -- PIN 해시 대조
  if v_pin !~ '^\d{4}$' or crypt(v_pin, v_char.pin_hash) <> v_char.pin_hash then
    v_new_attempts := coalesce(v_char.failed_attempts, 0) + 1;

    if v_new_attempts >= 5 then
      v_until := v_now + interval '60 seconds';
      update public.characters
         set failed_attempts = v_new_attempts,
             locked_until = v_until,
             updated_at = v_now
       where id = v_char.id;

      insert into public.audit_log (rpc_name, actor_character_id, payload, ok)
      values (
        'api_auth_character',
        v_char.id,
        jsonb_build_object(
          'event', 'PIN_LOCKED',
          'failed_attempts', v_new_attempts,
          'locked_until', v_until
        ),
        false
      );

      return jsonb_build_object(
        'ok', false,
        'code', 'LOCKED',
        'attempts_left', 0,
        'retry_after_sec', 60,
        'until', v_until
      );
    else
      update public.characters
         set failed_attempts = v_new_attempts,
             locked_until = null,
             updated_at = v_now
       where id = v_char.id;

      return jsonb_build_object(
        'ok', false,
        'code', 'BAD_PIN',
        'attempts_left', 5 - v_new_attempts
      );
    end if;
  end if;

  -- PIN 검증 통과 후 동시접속 20인 정원 검사 (기존 활성 세션 보유 캐릭터의 재접속은 허용)
  select exists (
    select 1
      from public.sessions s
     where s.character_id = v_char.id
       and s.expires_at > v_now
       and s.last_seen_at >= (v_now - interval '90 seconds')
  ) into v_has_active_session;

  select count(distinct s.character_id)::int
    into v_active_count
    from public.sessions s
    join public.characters c on c.id = s.character_id
   where c.room_code = v_room
     and c.deleted_at is null
     and s.expires_at > v_now
     and s.last_seen_at >= (v_now - interval '90 seconds');

  if (not v_has_active_session) and v_active_count >= 20 then
    return jsonb_build_object(
      'ok', false,
      'code', 'ROOM_FULL',
      'active_count', v_active_count,
      'max_players', 20,
      'error', '월드 동시접속 정원(20/20명)이 가득 찼습니다.'
    );
  end if;

  update public.characters
     set failed_attempts = 0,
         locked_until = null,
         last_seen_at = v_now,
         updated_at = v_now
   where id = v_char.id;

  if v_char.account_id is not null then
    update public.accounts
       set last_seen_at = v_now
     where id = v_char.account_id;
  end if;

  v_token := encode(gen_random_bytes(24), 'hex');
  v_token_hash := encode(digest(convert_to(v_token, 'UTF8'), 'sha256'), 'hex');

  insert into public.sessions (token_hash, character_id, issued_at, expires_at, last_seen_at)
  values (v_token_hash, v_char.id, v_now, v_now + interval '30 days', v_now);

  insert into public.audit_log (rpc_name, actor_character_id, payload, ok)
  values (
    'api_auth_character',
    v_char.id,
    jsonb_build_object(
      'event', 'AUTH_OK',
      'reconnect', v_has_active_session
    ),
    true
  );

  return jsonb_build_object(
    'ok', true,
    'session_token', v_token,
    'active_count', case when v_has_active_session then v_active_count else v_active_count + 1 end,
    'max_players', 20,
    'character', jsonb_build_object(
      'id', v_char.id,
      'name', v_char.name,
      'class_id', v_char.class_id,
      'level', v_char.level
    )
  );
end;
$$;

-- ----------------------------------------------------------------------------
-- 6) api_get_character: 휴면 세션 복귀 시 20인 정원 검사 및 활성 세션 last_seen_at 갱신
-- ----------------------------------------------------------------------------
create or replace function public.api_get_character(p_token text)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_token text := trim(coalesce(p_token, ''));
  v_token_hash text;
  v_now timestamptz := now();
  v_char record;
  v_has_active_session boolean := false;
  v_active_count int := 0;
  v_alignment int := 500;
  v_pk_count int := 0;
  v_lawful_kills int := 0;
  v_items jsonb := '[]'::jsonb;
  v_warehouse jsonb := '[]'::jsonb;
  v_guild jsonb := null;
begin
  if v_token = '' then
    return jsonb_build_object('ok', false, 'code', 'INVALID_SESSION');
  end if;

  v_token_hash := encode(digest(convert_to(v_token, 'UTF8'), 'sha256'), 'hex');

  select
    c.id,
    c.account_id,
    c.room_code,
    c.name,
    c.class_id,
    c.level,
    c.exp,
    c.cur,
    c.warehouse_cur,
    c.stat_points,
    c.last_map,
    c.zone_id,
    c.last_x,
    c.last_y,
    c.hp,
    c.max_hp,
    c.power_score,
    c.client_prefs,
    c.created_at,
    c.updated_at
  into v_char
  from public.sessions s
  join public.characters c on c.id = s.character_id
  where s.token_hash = v_token_hash
    and s.expires_at > v_now
    and c.deleted_at is null
  limit 1;

  if not found then
    return jsonb_build_object('ok', false, 'code', 'INVALID_SESSION');
  end if;

  select exists (
    select 1
      from public.sessions s
     where s.character_id = v_char.id
       and s.expires_at > v_now
       and s.last_seen_at >= (v_now - interval '90 seconds')
  ) into v_has_active_session;

  if not v_has_active_session then
    perform pg_advisory_xact_lock(hashtext('valtra_room_' || v_char.room_code));

    select exists (
      select 1
        from public.sessions s
       where s.character_id = v_char.id
         and s.expires_at > v_now
         and s.last_seen_at >= (v_now - interval '90 seconds')
    ) into v_has_active_session;
  end if;

  if not v_has_active_session then
    select count(distinct s.character_id)::int
      into v_active_count
      from public.sessions s
      join public.characters c on c.id = s.character_id
     where c.room_code = v_char.room_code
       and c.deleted_at is null
       and s.expires_at > v_now
       and s.last_seen_at >= (v_now - interval '90 seconds');

    if v_active_count >= 20 then
      return jsonb_build_object(
        'ok', false,
        'code', 'ROOM_FULL',
        'active_count', v_active_count,
        'max_players', 20,
        'error', '월드 동시접속 정원(20/20명)이 가득 찼습니다.'
      );
    end if;
  end if;

  update public.sessions
     set last_seen_at = v_now
   where token_hash = v_token_hash;

  update public.characters
     set last_seen_at = v_now
   where id = v_char.id;

  if v_char.account_id is not null then
    update public.accounts
       set last_seen_at = v_now
     where id = v_char.account_id;
  end if;

  select coalesce(a.alignment_score, a.value, 500),
         coalesce(a.pk_count, 0),
         coalesce(a.lawful_kills, 0)
    into v_alignment, v_pk_count, v_lawful_kills
    from public.alignments a
   where a.character_id = v_char.id;
  v_alignment := coalesce(v_alignment, 500);
  v_pk_count := coalesce(v_pk_count, 0);
  v_lawful_kills := coalesce(v_lawful_kills, 0);

  select coalesce(
           jsonb_agg(
             jsonb_build_object(
               'id', ci.id,
               'item_id', ci.item_id,
               'enhance', ci.enhance,
               'qty', ci.qty,
               'bag_slot', ci.bag_slot,
               'equip_slot', ci.equip_slot,
               'equipped', ci.equipped,
               'durability', ci.durability,
               'bound', ci.bound
             )
             order by ci.equipped desc, ci.bag_slot asc nulls first, ci.id asc
           ),
           '[]'::jsonb
         )
    into v_items
    from public.character_items ci
   where ci.character_id = v_char.id
     and not (ci.equipped = false and coalesce(ci.bag_slot, -1) >= 100);

  select coalesce(
           jsonb_agg(
             jsonb_build_object(
               'id', ci.id,
               'item_id', ci.item_id,
               'enhance', ci.enhance,
               'qty', ci.qty,
               'bag_slot', ci.bag_slot,
               'equip_slot', ci.equip_slot,
               'equipped', ci.equipped,
               'durability', ci.durability,
               'bound', ci.bound
             )
             order by ci.bag_slot asc, ci.id asc
           ),
           '[]'::jsonb
         )
    into v_warehouse
    from public.character_items ci
   where ci.character_id = v_char.id
     and ci.equipped = false
     and coalesce(ci.bag_slot, -1) >= 100;

  select jsonb_build_object(
           'id', g.id,
           'name', g.name,
           'level', g.level,
           'rank', gm.role,
           'role', gm.role
         )
    into v_guild
    from public.guild_members gm
    join public.guilds g on g.id = gm.guild_id
   where gm.character_id = v_char.id
     and gm.status = 'joined'
     and g.status = 'active'
   limit 1;

  return jsonb_build_object(
    'ok', true,
    'character', jsonb_build_object(
      'id', v_char.id,
      'room_code', v_char.room_code,
      'name', v_char.name,
      'class_id', v_char.class_id,
      'level', v_char.level,
      'exp', v_char.exp,
      'cur', v_char.cur,
      'warehouse_cur', v_char.warehouse_cur,
      'stat_points', v_char.stat_points,
      'last_map', v_char.last_map,
      'zone_id', v_char.zone_id,
      'last_x', v_char.last_x,
      'last_y', v_char.last_y,
      'hp', v_char.hp,
      'max_hp', v_char.max_hp,
      'power_score', v_char.power_score,
      'client_prefs', v_char.client_prefs,
      'created_at', v_char.created_at,
      'updated_at', v_char.updated_at
    ),
    'alignment', v_alignment,
    'alignment_detail', jsonb_build_object(
      'alignment_score', v_alignment,
      'tier', public.get_alignment_tier(v_alignment),
      'pk_count', v_pk_count,
      'lawful_kills', v_lawful_kills
    ),
    'items', v_items,
    'warehouse', v_warehouse,
    'guild', v_guild
  );
end;
$$;

-- ----------------------------------------------------------------------------
-- 7) api_party_get_state: 10초 소셜 상태 폴링과 연동해 활성 세션 last_seen_at 하트비트 갱신
-- ----------------------------------------------------------------------------
create or replace function public.api_party_get_state(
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
  v_caller record;
  v_party record;
  v_party_json jsonb := null;
  v_members_json jsonb := '[]'::jsonb;
  v_invites_json jsonb := '[]'::jsonb;
  v_member_count int := 0;
begin
  if v_token = '' then
    return jsonb_build_object('ok', false, 'code', 'INVALID_SESSION', 'error', 'Invalid or expired session token');
  end if;

  v_token_hash := encode(digest(convert_to(v_token, 'UTF8'), 'sha256'), 'hex');

  select c.id, c.room_code, c.name, c.class_id, c.level
    into v_caller
    from public.sessions s
    join public.characters c on c.id = s.character_id
   where s.token_hash = v_token_hash
     and s.expires_at > v_now
     and c.deleted_at is null
   limit 1;

  if not found then
    return jsonb_build_object('ok', false, 'code', 'INVALID_SESSION', 'error', 'Invalid or expired session token');
  end if;

  -- 90초 활성 윈도우 내 세션만 하트비트 연장 (만료 회수된 유령 세션이 백그라운드 폴링으로 정원을 우회 부활시키지 못하도록 차단)
  update public.sessions
     set last_seen_at = v_now
   where token_hash = v_token_hash
     and expires_at > v_now
     and last_seen_at >= (v_now - interval '90 seconds');

  if found then
    update public.characters
       set last_seen_at = v_now
     where id = v_caller.id;
  end if;

  select p.id, p.room_id, p.room_code, p.status, p.leader_character_id, p.max_members, p.created_at, p.updated_at
    into v_party
    from public.party_members pm
    join public.parties p on p.id = pm.party_id
   where pm.character_id = v_caller.id
     and pm.status = 'joined'
     and p.status = 'active'
   limit 1;

  if found then
    select coalesce(
             jsonb_agg(
               jsonb_build_object(
                 'character_id', c.id,
                 'name', c.name,
                 'class_id', c.class_id,
                 'level', c.level,
                 'is_leader', (c.id = v_party.leader_character_id),
                 'status', pm.status,
                 'joined_at', pm.joined_at
               )
               order by (c.id = v_party.leader_character_id) desc, pm.joined_at asc, c.id asc
             ),
             '[]'::jsonb
           ),
           count(*)::int
      into v_members_json, v_member_count
      from public.party_members pm
      join public.characters c on c.id = pm.character_id
     where pm.party_id = v_party.id
       and pm.status = 'joined'
       and c.deleted_at is null;

    v_party_json := jsonb_build_object(
      'id', v_party.id,
      'room_id', v_party.room_id,
      'room_code', v_party.room_code,
      'status', v_party.status,
      'leader_character_id', v_party.leader_character_id,
      'max_members', v_party.max_members,
      'member_count', v_member_count,
      'created_at', v_party.created_at,
      'updated_at', v_party.updated_at
    );
  end if;

  select coalesce(
           jsonb_agg(
             jsonb_build_object(
               'party_id', p.id,
               'room_id', p.room_id,
               'room_code', p.room_code,
               'leader_character_id', p.leader_character_id,
               'leader_name', coalesce(ldr.name, ''),
               'invited_by', pm.invited_by,
               'invited_by_name', coalesce(inv.name, ldr.name, ''),
               'member_count', (
                 select count(*)::int
                   from public.party_members pm2
                  where pm2.party_id = p.id
                    and pm2.status = 'joined'
               ),
               'max_members', p.max_members,
               'invited_at', pm.updated_at
             )
             order by pm.updated_at desc
           ),
           '[]'::jsonb
         )
    into v_invites_json
    from public.party_members pm
    join public.parties p on p.id = pm.party_id
    left join public.characters ldr on ldr.id = p.leader_character_id
    left join public.characters inv on inv.id = pm.invited_by
   where pm.character_id = v_caller.id
     and pm.status = 'invited'
     and p.status = 'active';

  return jsonb_build_object(
    'ok', true,
    'character_id', v_caller.id,
    'party', v_party_json,
    'members', v_members_json,
    'invites', v_invites_json
  );
end;
$$;

-- ----------------------------------------------------------------------------
-- 8) api_ranking_top: 기본 반환 상한 20위 및 최대 반환 상한 1~20위 클램프 확장
-- ----------------------------------------------------------------------------
create or replace function public.api_ranking_top(
  p_room text,
  p_metric text default 'power_score',
  p_limit int default 20
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_room text := trim(coalesce(p_room, ''));
  v_metric text := coalesce(p_metric, 'power_score');
  v_limit int := least(greatest(coalesce(p_limit, 20), 1), 20);
  v_rows jsonb := '[]'::jsonb;
begin
  if char_length(v_room) < 2 or char_length(v_room) > 16 then
    return jsonb_build_object('ok', false, 'code', 'INVALID_ROOM');
  end if;

  if v_metric not in ('power_score', 'level', 'cur') then
    v_metric := 'power_score';
  end if;

  select coalesce(
           jsonb_agg(
             jsonb_build_object(
               'name', sub.name,
               'class_id', sub.class_id,
               'level', sub.level,
               'exp', sub.exp,
               'cur', sub.cur,
               'power_score', sub.power_score,
               'alignment', sub.alignment,
               'weapon_item_id', sub.weapon_item_id,
               'weapon_enhance', sub.weapon_enhance,
               'weapon_text', sub.weapon_text,
               'updated_at', sub.updated_at
             )
           ),
           '[]'::jsonb
         )
    into v_rows
    from (
      select
        c.name,
        c.class_id,
        c.level,
        c.exp,
        c.cur,
        c.power_score,
        coalesce(a.alignment_score, a.value, 500) as alignment,
        w.item_id as weapon_item_id,
        coalesce(w.enhance, 0) as weapon_enhance,
        case
          when w.item_id is null then '맨손'
          when w.enhance > 0 then '+' || w.enhance::text || ' ' || w.item_id
          else w.item_id
        end as weapon_text,
        c.updated_at
      from public.characters c
      left join public.alignments a
        on a.character_id = c.id
      left join public.character_items w
        on w.character_id = c.id
       and w.equipped = true
       and w.equip_slot = 'weapon'
      where c.room_code = v_room
        and c.deleted_at is null
      order by
        case when v_metric = 'level' then c.level::bigint
             when v_metric = 'cur' then c.cur
             else c.power_score::bigint
        end desc,
        c.level desc,
        c.power_score desc,
        c.exp desc
      limit v_limit
    ) sub;

  return jsonb_build_object(
    'ok', true,
    'room_code', v_room,
    'metric', v_metric,
    'limit', v_limit,
    'rankings', v_rows
  );
end;
$$;

-- ----------------------------------------------------------------------------
-- 9) 함수 실행 권한 정리: PUBLIC 회수 후 anon, authenticated 에만 GRANT EXECUTE
-- ----------------------------------------------------------------------------
revoke all on function public.api_health() from public;
revoke all on function public.api_room_summary(text, text) from public;
revoke all on function public.api_create_character(text, text, text, text) from public;
revoke all on function public.api_auth_character(text, text, text) from public;
revoke all on function public.api_get_character(text) from public;
revoke all on function public.api_party_get_state(text) from public;
revoke all on function public.api_ranking_top(text, text, int) from public;

grant execute on function public.api_health() to anon, authenticated;
grant execute on function public.api_room_summary(text, text) to anon, authenticated;
grant execute on function public.api_create_character(text, text, text, text) to anon, authenticated;
grant execute on function public.api_auth_character(text, text, text) to anon, authenticated;
grant execute on function public.api_get_character(text) to anon, authenticated;
grant execute on function public.api_party_get_state(text) to anon, authenticated;
grant execute on function public.api_ranking_top(text, text, int) to anon, authenticated;

-- ----------------------------------------------------------------------------
-- 10) PostgREST 스키마 캐시 즉시 리로드
-- ----------------------------------------------------------------------------
notify pgrst, 'reload schema';
