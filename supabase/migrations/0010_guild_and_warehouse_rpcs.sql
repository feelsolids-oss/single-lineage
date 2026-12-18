-- ============================================================================
-- 0010_guild_and_warehouse_rpcs.sql
-- 발트라 연대기 Stage 4 (P4-4): 결의단(guild) 관리 및 직책 권한(403)·행 잠금 공용 창고 RPC 8종
-- - 락 계층 고정: public.guilds(id) -> public.guild_warehouse_items(id ASC)
--                -> public.characters(id) -> public.character_items(id ASC)
-- - 결의단 창설 비용 1,000 크로니아 원자 차감, 부분 유니크 인덱스로 중복 가입 차단
-- - 외부인/일반 단원 권한 경계 시 status_code = 403 명시 반환
-- - 최후 1인 탈퇴 시 공용 창고 잔여 자산 증발 방지(WAREHOUSE_NOT_EMPTY)
-- - 모든 SECURITY DEFINER 함수에 SET search_path = public 명시
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1) 결의단 및 공용 창고 스키마 멱등 보강·RLS 잠금
-- ----------------------------------------------------------------------------

-- 1-A. guilds: warehouse_cur, status('active'/'disbanded'), max_members(2..50), 이름 길이 제약 보강
alter table public.guilds
  alter column room_code set default 'main';

alter table public.guilds
  add column if not exists warehouse_cur bigint not null default 0,
  add column if not exists status text not null default 'active',
  add column if not exists disbanded_at timestamptz;

alter table public.guilds
  alter column max_members type integer using max_members::integer,
  alter column max_members set default 10;

update public.guilds
   set warehouse_cur = greatest(0, coalesce(warehouse_cur, vault_cur, 0)),
       leader_character_id = coalesce(leader_character_id, master_character_id)
 where warehouse_cur <> greatest(0, coalesce(warehouse_cur, vault_cur, 0))
    or (leader_character_id is null and master_character_id is not null);

alter table public.guilds
  drop constraint if exists guilds_vault_cur_check;

alter table public.guilds
  drop constraint if exists guilds_warehouse_cur_check;

alter table public.guilds
  add constraint guilds_warehouse_cur_check
  check (warehouse_cur >= 0 and vault_cur >= 0);

alter table public.guilds
  drop constraint if exists guilds_max_members_check;

alter table public.guilds
  add constraint guilds_max_members_check
  check (max_members between 2 and 50);

alter table public.guilds
  drop constraint if exists guilds_status_check;

alter table public.guilds
  add constraint guilds_status_check
  check (status in ('active', 'disbanded'));

alter table public.guilds
  drop constraint if exists guilds_name_len_check;

alter table public.guilds
  add constraint guilds_name_len_check
  check (char_length(btrim(name)) between 2 and 16);

create unique index if not exists uq_guilds_room_lower_name
  on public.guilds (room_code, lower(name));

create index if not exists idx_guilds_room_status
  on public.guilds (room_code, status, created_at desc);

create index if not exists idx_guilds_leader_character_id
  on public.guilds (leader_character_id);

-- 1-B. guild_members: role('leader'/'officer'/'member'), status('joined') 및 활성 단일 소속 부분 유니크 인덱스
drop index if exists public.uq_guild_members_single_guild;

alter table public.guild_members
  add column if not exists status text not null default 'joined';

update public.guild_members
   set role = case when role = 'master' then 'leader' else role end,
       rank = case when rank = 'master' then 'leader' else rank end
 where role = 'master' or rank = 'master';

alter table public.guild_members
  drop constraint if exists guild_members_role_check;

alter table public.guild_members
  add constraint guild_members_role_check
  check (role in ('leader', 'officer', 'member'));

alter table public.guild_members
  drop constraint if exists guild_members_rank_check;

alter table public.guild_members
  add constraint guild_members_rank_check
  check (rank in ('leader', 'master', 'officer', 'member'));

alter table public.guild_members
  drop constraint if exists guild_members_status_check;

alter table public.guild_members
  add constraint guild_members_status_check
  check (status in ('invited', 'joined', 'left'));

create unique index if not exists uq_guild_members_active_joined
  on public.guild_members (character_id)
  where status = 'joined';

create index if not exists idx_guild_members_guild_status_role
  on public.guild_members (guild_id, status, role, joined_at asc);

-- 1-C. guild_warehouse_items: uuid PK, qty > 0, enhance >= 0 및 메타데이터 무파괴 멱등 정비
alter table public.guild_warehouse_items
  drop constraint if exists uq_guild_warehouse_guild_slot;

alter table public.guild_warehouse_items
  alter column slot_index drop not null;

do $$
begin
  if exists (
    select 1
      from information_schema.columns
     where table_schema = 'public'
       and table_name = 'guild_warehouse_items'
       and column_name = 'id'
       and data_type <> 'uuid'
  ) then
    alter table public.guild_warehouse_items
      alter column id drop default;
    alter table public.guild_warehouse_items
      alter column id type uuid using gen_random_uuid();
    alter table public.guild_warehouse_items
      alter column id set default gen_random_uuid();
    drop sequence if exists public.guild_warehouse_items_id_seq;
  end if;
end;
$$;

alter table public.guild_warehouse_items
  alter column enhance type integer using enhance::integer,
  alter column enhance set default 0;

alter table public.guild_warehouse_items
  add column if not exists meta jsonb not null default '{}'::jsonb;

alter table public.guild_warehouse_items
  drop constraint if exists guild_warehouse_items_qty_check;

alter table public.guild_warehouse_items
  add constraint guild_warehouse_items_qty_check
  check (qty > 0 and qty <= 9999);

alter table public.guild_warehouse_items
  drop constraint if exists guild_warehouse_items_enhance_check;

alter table public.guild_warehouse_items
  add constraint guild_warehouse_items_enhance_check
  check (enhance >= 0 and enhance <= 15);

create index if not exists idx_guild_warehouse_items_guild_created
  on public.guild_warehouse_items (guild_id, created_at asc);

-- 1-D. 3개 테이블 모두 RLS 활성화 및 직접 접근 원천 차단 유지
revoke all on table
  public.guilds,
  public.guild_members,
  public.guild_warehouse_items
from public, anon, authenticated;

alter table public.guilds enable row level security;
alter table public.guild_members enable row level security;
alter table public.guild_warehouse_items enable row level security;

-- ----------------------------------------------------------------------------
-- 2) api_health 버전 갱신 (SET search_path = public)
-- ----------------------------------------------------------------------------
create or replace function public.api_health()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
begin
  return jsonb_build_object(
    'ok', true,
    'db_time', now(),
    'schema_version', '0010_guild_and_warehouse_rpcs'
  );
end;
$$;

-- ----------------------------------------------------------------------------
-- 3) 서버 권위 결의단 라이프사이클 RPC 5종 (SECURITY DEFINER + SET search_path = public)
-- ----------------------------------------------------------------------------

-- 3-1) api_guild_get_state: 소속 결의단·단원 명단·공용 창고 요약(소속원 한정) 또는 공개 결의단 목록 조회
create or replace function public.api_guild_get_state(
  p_session_token text,
  p_guild_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_token text := trim(coalesce(p_session_token, ''));
  v_token_hash text;
  v_caller record;
  v_my_guild_id uuid := null;
  v_my_role text := null;
  v_target_guild_id uuid := null;
  v_guild public.guilds%rowtype;
  v_leader_name text := '';
  v_members_json jsonb := '[]'::jsonb;
  v_member_count int := 0;
  v_wh_item_count int := 0;
  v_wh_summary jsonb := null;
  v_public_guilds jsonb := '[]'::jsonb;
begin
  if v_token = '' then
    return jsonb_build_object('ok', false, 'code', 'INVALID_SESSION', 'error', 'INVALID_SESSION');
  end if;

  v_token_hash := encode(extensions.digest(convert_to(v_token, 'UTF8'), 'sha256'), 'hex');

  select c.id, c.room_code, c.name, c.class_id, c.level, c.cur
    into v_caller
    from public.sessions s
    join public.characters c on c.id = s.character_id
   where s.token_hash = v_token_hash
     and s.expires_at > now()
     and c.deleted_at is null
   limit 1;

  if not found then
    return jsonb_build_object('ok', false, 'code', 'INVALID_SESSION', 'error', 'INVALID_SESSION');
  end if;

  -- 본인 현재 소속 활성 결의단 확인
  select gm.guild_id, gm.role
    into v_my_guild_id, v_my_role
    from public.guild_members gm
    join public.guilds g on g.id = gm.guild_id
   where gm.character_id = v_caller.id
     and gm.status = 'joined'
     and g.status = 'active'
   limit 1;

  -- 같은 방의 활성 결의단 공개 요약 목록
  select coalesce(
           jsonb_agg(
             jsonb_build_object(
               'id', g.id,
               'name', g.name,
               'notice', g.notice,
               'level', g.level,
               'status', g.status,
               'leader_character_id', g.leader_character_id,
               'leader_name', coalesce(lc.name, ''),
               'member_count', coalesce(mc.cnt, 0),
               'max_members', g.max_members,
               'created_at', g.created_at
             )
             order by g.created_at asc
           ),
           '[]'::jsonb
         )
    into v_public_guilds
    from public.guilds g
    left join public.characters lc on lc.id = g.leader_character_id
    left join lateral (
      select count(*)::int as cnt
        from public.guild_members gm2
       where gm2.guild_id = g.id
         and gm2.status = 'joined'
    ) mc on true
   where g.room_code = v_caller.room_code
     and g.status = 'active';

  v_target_guild_id := coalesce(p_guild_id, v_my_guild_id);

  if v_target_guild_id is null then
    return jsonb_build_object(
      'ok', true,
      'character_id', v_caller.id,
      'my_role', null,
      'guild', null,
      'members', '[]'::jsonb,
      'warehouse_summary', null,
      'public_guilds', v_public_guilds
    );
  end if;

  select *
    into v_guild
    from public.guilds g
   where g.id = v_target_guild_id
   limit 1;

  if not found then
    return jsonb_build_object('ok', false, 'code', 'GUILD_NOT_FOUND', 'error', 'GUILD_NOT_FOUND');
  end if;

  select coalesce(c.name, '')
    into v_leader_name
    from public.characters c
   where c.id = v_guild.leader_character_id;

  select count(*)::int,
         coalesce(
           jsonb_agg(
             jsonb_build_object(
               'character_id', c.id,
               'name', c.name,
               'class', c.class_id,
               'class_id', c.class_id,
               'level', c.level,
               'role', gm.role,
               'joined_at', gm.joined_at
             )
             order by
               (case gm.role when 'leader' then 0 when 'officer' then 1 else 2 end) asc,
               gm.joined_at asc,
               c.id asc
           ),
           '[]'::jsonb
         )
    into v_member_count, v_members_json
    from public.guild_members gm
    join public.characters c on c.id = gm.character_id
   where gm.guild_id = v_guild.id
     and gm.status = 'joined'
     and c.deleted_at is null;

  -- 본인 소속 결의단일 때만 공용 창고 요약 노출
  if v_my_guild_id is not null and v_my_guild_id = v_guild.id then
    select count(*)::int
      into v_wh_item_count
      from public.guild_warehouse_items gwi
     where gwi.guild_id = v_guild.id
       and gwi.qty > 0;

    v_wh_summary := jsonb_build_object(
      'warehouse_cur', greatest(0, coalesce(v_guild.warehouse_cur, v_guild.vault_cur, 0)),
      'item_count', v_wh_item_count
    );
  end if;

  return jsonb_build_object(
    'ok', true,
    'character_id', v_caller.id,
    'my_role', case when v_my_guild_id = v_guild.id then v_my_role else null end,
    'guild', jsonb_build_object(
      'id', v_guild.id,
      'room_code', v_guild.room_code,
      'name', v_guild.name,
      'notice', v_guild.notice,
      'level', v_guild.level,
      'status', v_guild.status,
      'leader_character_id', v_guild.leader_character_id,
      'leader_name', coalesce(v_leader_name, ''),
      'member_count', v_member_count,
      'max_members', v_guild.max_members,
      'warehouse_cur', case
        when v_my_guild_id = v_guild.id then greatest(0, coalesce(v_guild.warehouse_cur, v_guild.vault_cur, 0))
        else null
      end,
      'created_at', v_guild.created_at,
      'updated_at', v_guild.updated_at
    ),
    'members', v_members_json,
    'warehouse_summary', v_wh_summary,
    'public_guilds', v_public_guilds
  );
end;
$$;

-- 3-2) api_guild_create: 창설 비용 1,000 크로니아 차감 및 단장('leader') 즉시 등록
create or replace function public.api_guild_create(
  p_session_token text,
  p_name text,
  p_notice text default ''
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_token text := trim(coalesce(p_session_token, ''));
  v_token_hash text;
  v_caller_id uuid;
  v_caller_char public.characters%rowtype;
  v_clean_name text := btrim(coalesce(p_name, ''));
  v_clean_notice text := left(trim(coalesce(p_notice, '')), 200);
  v_creation_fee constant bigint := 1000;
  v_guild_id uuid;
  v_new_cur bigint;
  v_now timestamptz := now();
begin
  if v_token = '' then
    return jsonb_build_object('ok', false, 'code', 'INVALID_SESSION', 'error', 'INVALID_SESSION');
  end if;

  if char_length(v_clean_name) < 2 or char_length(v_clean_name) > 16 then
    return jsonb_build_object('ok', false, 'code', 'INVALID_GUILD_NAME', 'error', 'INVALID_GUILD_NAME');
  end if;

  v_token_hash := encode(extensions.digest(convert_to(v_token, 'UTF8'), 'sha256'), 'hex');

  select s.character_id
    into v_caller_id
    from public.sessions s
    join public.characters c on c.id = s.character_id
   where s.token_hash = v_token_hash
     and s.expires_at > v_now
     and c.deleted_at is null
   limit 1;

  if v_caller_id is null then
    return jsonb_build_object('ok', false, 'code', 'INVALID_SESSION', 'error', 'INVALID_SESSION');
  end if;

  select *
    into v_caller_char
    from public.characters c
   where c.id = v_caller_id
     and c.deleted_at is null
     for update;

  if not found then
    return jsonb_build_object('ok', false, 'code', 'INVALID_SESSION', 'error', 'INVALID_SESSION');
  end if;

  -- 동일 방 내 결의단 동시 창설 이름 경쟁 직렬화
  perform pg_advisory_xact_lock(hashtext('valtra_guild_' || v_caller_char.room_code));

  -- 해산된 결의단에 남아 있을 수 있는 구 멤버 레코드 정리
  delete from public.guild_members gm
   using public.guilds g
   where gm.guild_id = g.id
     and gm.character_id = v_caller_id
     and g.status = 'disbanded';

  if exists (
    select 1
      from public.guild_members gm
      join public.guilds g on g.id = gm.guild_id
     where gm.character_id = v_caller_id
       and gm.status = 'joined'
       and g.status = 'active'
  ) then
    return jsonb_build_object('ok', false, 'code', 'ALREADY_IN_GUILD', 'error', 'ALREADY_IN_GUILD');
  end if;

  if exists (
    select 1
      from public.guilds g
     where g.room_code = v_caller_char.room_code
       and lower(btrim(g.name)) = lower(v_clean_name)
  ) then
    return jsonb_build_object('ok', false, 'code', 'GUILD_NAME_TAKEN', 'error', 'GUILD_NAME_TAKEN');
  end if;

  if v_caller_char.cur < v_creation_fee then
    return jsonb_build_object(
      'ok', false,
      'code', 'INSUFFICIENT_CURRENCY',
      'error', 'INSUFFICIENT_CURRENCY',
      'required_cur', v_creation_fee,
      'available_cur', v_caller_char.cur
    );
  end if;

  v_new_cur := v_caller_char.cur - v_creation_fee;
  update public.characters
     set cur = v_new_cur,
         updated_at = v_now
   where id = v_caller_id;

  insert into public.guilds (
    room_code,
    name,
    notice,
    master_character_id,
    leader_character_id,
    level,
    vault_cur,
    warehouse_cur,
    max_members,
    status,
    created_at,
    updated_at
  )
  values (
    v_caller_char.room_code,
    v_clean_name,
    v_clean_notice,
    v_caller_id,
    v_caller_id,
    1,
    0,
    0,
    10,
    'active',
    v_now,
    v_now
  )
  returning id into v_guild_id;

  insert into public.guild_members (
    guild_id,
    character_id,
    rank,
    role,
    status,
    joined_at,
    updated_at
  )
  values (
    v_guild_id,
    v_caller_id,
    'leader',
    'leader',
    'joined',
    v_now,
    v_now
  );

  insert into public.audit_log (rpc_name, actor_character_id, payload, ok)
  values (
    'api_guild_create',
    v_caller_id,
    jsonb_build_object(
      'guild_id', v_guild_id,
      'name', v_clean_name,
      'creation_fee', v_creation_fee,
      'cur_before', v_caller_char.cur,
      'cur_after', v_new_cur
    ),
    true
  );

  return public.api_guild_get_state(v_token, v_guild_id)
    || jsonb_build_object(
      'guild_id', v_guild_id,
      'creation_fee', v_creation_fee,
      'character_cur_after', v_new_cur
    );
end;
$$;

-- 3-3) api_guild_join: 활성 결의단 가입 (정원 및 중복 소속 검증)
create or replace function public.api_guild_join(
  p_session_token text,
  p_guild_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_token text := trim(coalesce(p_session_token, ''));
  v_token_hash text;
  v_caller record;
  v_guild public.guilds%rowtype;
  v_joined_count int := 0;
  v_now timestamptz := now();
begin
  if v_token = '' then
    return jsonb_build_object('ok', false, 'code', 'INVALID_SESSION', 'error', 'INVALID_SESSION');
  end if;

  if p_guild_id is null then
    return jsonb_build_object('ok', false, 'code', 'INVALID_GUILD', 'error', 'INVALID_GUILD');
  end if;

  v_token_hash := encode(extensions.digest(convert_to(v_token, 'UTF8'), 'sha256'), 'hex');

  select c.id, c.room_code, c.name
    into v_caller
    from public.sessions s
    join public.characters c on c.id = s.character_id
   where s.token_hash = v_token_hash
     and s.expires_at > v_now
     and c.deleted_at is null
   limit 1;

  if not found then
    return jsonb_build_object('ok', false, 'code', 'INVALID_SESSION', 'error', 'INVALID_SESSION');
  end if;

  -- 락 계층: guilds -> characters
  select *
    into v_guild
    from public.guilds g
   where g.id = p_guild_id
     for update;

  if not found or v_guild.status <> 'active' then
    return jsonb_build_object('ok', false, 'code', 'GUILD_NOT_ACTIVE', 'error', 'GUILD_NOT_ACTIVE');
  end if;

  if v_guild.room_code <> v_caller.room_code then
    return jsonb_build_object('ok', false, 'code', 'ROOM_MISMATCH', 'error', 'ROOM_MISMATCH');
  end if;

  perform 1
    from public.characters c
   where c.id = v_caller.id
     for update;

  delete from public.guild_members gm
   using public.guilds g
   where gm.guild_id = g.id
     and gm.character_id = v_caller.id
     and g.status = 'disbanded';

  if exists (
    select 1
      from public.guild_members gm
      join public.guilds g on g.id = gm.guild_id
     where gm.character_id = v_caller.id
       and gm.status = 'joined'
       and g.status = 'active'
  ) then
    return jsonb_build_object('ok', false, 'code', 'ALREADY_IN_GUILD', 'error', 'ALREADY_IN_GUILD');
  end if;

  select count(*)::int
    into v_joined_count
    from public.guild_members gm
   where gm.guild_id = p_guild_id
     and gm.status = 'joined';

  if v_joined_count >= coalesce(v_guild.max_members, 10) then
    return jsonb_build_object(
      'ok', false,
      'code', 'GUILD_FULL',
      'error', 'GUILD_FULL',
      'joined_count', v_joined_count,
      'max_members', coalesce(v_guild.max_members, 10)
    );
  end if;

  insert into public.guild_members (
    guild_id,
    character_id,
    rank,
    role,
    status,
    joined_at,
    updated_at
  )
  values (
    p_guild_id,
    v_caller.id,
    'member',
    'member',
    'joined',
    v_now,
    v_now
  )
  on conflict (guild_id, character_id)
  do update set
    rank = 'member',
    role = 'member',
    status = 'joined',
    joined_at = excluded.joined_at,
    updated_at = excluded.updated_at;

  update public.guilds
     set updated_at = v_now
   where id = p_guild_id;

  insert into public.audit_log (rpc_name, actor_character_id, payload, ok)
  values (
    'api_guild_join',
    v_caller.id,
    jsonb_build_object('guild_id', p_guild_id, 'joined_count', v_joined_count + 1),
    true
  );

  return public.api_guild_get_state(v_token, p_guild_id)
    || jsonb_build_object('guild_id', p_guild_id, 'role', 'member');
end;
$$;

-- 3-4) api_guild_set_role: 단장('leader') 전용 직책 임명 및 단장 위임 (비단장 호출 시 403 차단)
create or replace function public.api_guild_set_role(
  p_session_token text,
  p_target_character_id uuid,
  p_role text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_token text := trim(coalesce(p_session_token, ''));
  v_token_hash text;
  v_caller_id uuid;
  v_guild public.guilds%rowtype;
  v_caller_gm public.guild_members%rowtype;
  v_target_gm public.guild_members%rowtype;
  v_new_role text := lower(trim(coalesce(p_role, '')));
  v_final_leader uuid;
  v_now timestamptz := now();
begin
  if v_token = '' then
    return jsonb_build_object('ok', false, 'code', 'INVALID_SESSION', 'error', 'INVALID_SESSION');
  end if;

  v_token_hash := encode(extensions.digest(convert_to(v_token, 'UTF8'), 'sha256'), 'hex');

  select s.character_id
    into v_caller_id
    from public.sessions s
    join public.characters c on c.id = s.character_id
   where s.token_hash = v_token_hash
     and s.expires_at > v_now
     and c.deleted_at is null
   limit 1;

  if v_caller_id is null then
    return jsonb_build_object('ok', false, 'code', 'INVALID_SESSION', 'error', 'INVALID_SESSION');
  end if;

  select g.*
    into v_guild
    from public.guild_members gm
    join public.guilds g on g.id = gm.guild_id
   where gm.character_id = v_caller_id
     and gm.status = 'joined'
     and g.status = 'active'
     for update of g;

  if not found then
    return jsonb_build_object(
      'ok', false,
      'status_code', 403,
      'code', 'FORBIDDEN_NOT_GUILD_MEMBER',
      'error', 'FORBIDDEN_NOT_GUILD_MEMBER'
    );
  end if;

  select *
    into v_caller_gm
    from public.guild_members gm
   where gm.guild_id = v_guild.id
     and gm.character_id = v_caller_id
     and gm.status = 'joined'
     for update;

  if v_caller_gm.role <> 'leader' or v_guild.leader_character_id is distinct from v_caller_id then
    return jsonb_build_object(
      'ok', false,
      'status_code', 403,
      'code', 'FORBIDDEN_INSUFFICIENT_ROLE',
      'error', 'FORBIDDEN_INSUFFICIENT_ROLE'
    );
  end if;

  if v_new_role not in ('leader', 'officer', 'member') then
    return jsonb_build_object('ok', false, 'code', 'INVALID_ROLE', 'error', 'INVALID_ROLE');
  end if;

  if p_target_character_id is null or p_target_character_id = v_caller_id then
    return jsonb_build_object('ok', false, 'code', 'CANNOT_CHANGE_OWN_ROLE', 'error', 'CANNOT_CHANGE_OWN_ROLE');
  end if;

  select *
    into v_target_gm
    from public.guild_members gm
   where gm.guild_id = v_guild.id
     and gm.character_id = p_target_character_id
     and gm.status = 'joined'
     for update;

  if not found then
    return jsonb_build_object('ok', false, 'code', 'TARGET_NOT_GUILD_MEMBER', 'error', 'TARGET_NOT_GUILD_MEMBER');
  end if;

  if v_new_role = 'leader' then
    update public.guild_members
       set role = 'officer',
           rank = 'officer',
           updated_at = v_now
     where guild_id = v_guild.id
       and character_id = v_caller_id;

    update public.guild_members
       set role = 'leader',
           rank = 'leader',
           updated_at = v_now
     where guild_id = v_guild.id
       and character_id = p_target_character_id;

    update public.guilds
       set leader_character_id = p_target_character_id,
           master_character_id = p_target_character_id,
           updated_at = v_now
     where id = v_guild.id;

    v_final_leader := p_target_character_id;
  else
    update public.guild_members
       set role = v_new_role,
           rank = v_new_role,
           updated_at = v_now
     where guild_id = v_guild.id
       and character_id = p_target_character_id;

    update public.guilds
       set updated_at = v_now
     where id = v_guild.id;

    v_final_leader := v_guild.leader_character_id;
  end if;

  insert into public.audit_log (rpc_name, actor_character_id, payload, ok)
  values (
    'api_guild_set_role',
    v_caller_id,
    jsonb_build_object(
      'guild_id', v_guild.id,
      'target_character_id', p_target_character_id,
      'previous_role', v_target_gm.role,
      'new_role', v_new_role,
      'leader_character_id', v_final_leader
    ),
    true
  );

  return jsonb_build_object(
    'ok', true,
    'guild_id', v_guild.id,
    'target_character_id', p_target_character_id,
    'new_role', v_new_role,
    'leader_character_id', v_final_leader
  );
end;
$$;

-- 3-5) api_guild_leave: 탈퇴·단장 자동 위임(간부 우선) 및 최후 1인 창고 비어 있음 검증 해산
create or replace function public.api_guild_leave(
  p_session_token text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_token text := trim(coalesce(p_session_token, ''));
  v_token_hash text;
  v_caller_id uuid;
  v_guild public.guilds%rowtype;
  v_caller_gm public.guild_members%rowtype;
  v_other_count int := 0;
  v_wh_cur bigint := 0;
  v_wh_items_cnt int := 0;
  v_next_leader_id uuid := null;
  v_final_leader_id uuid := null;
  v_now timestamptz := now();
begin
  if v_token = '' then
    return jsonb_build_object('ok', false, 'code', 'INVALID_SESSION', 'error', 'INVALID_SESSION');
  end if;

  v_token_hash := encode(extensions.digest(convert_to(v_token, 'UTF8'), 'sha256'), 'hex');

  select s.character_id
    into v_caller_id
    from public.sessions s
    join public.characters c on c.id = s.character_id
   where s.token_hash = v_token_hash
     and s.expires_at > v_now
     and c.deleted_at is null
   limit 1;

  if v_caller_id is null then
    return jsonb_build_object('ok', false, 'code', 'INVALID_SESSION', 'error', 'INVALID_SESSION');
  end if;

  select g.*
    into v_guild
    from public.guild_members gm
    join public.guilds g on g.id = gm.guild_id
   where gm.character_id = v_caller_id
     and gm.status = 'joined'
     and g.status = 'active'
     for update of g;

  if not found then
    return jsonb_build_object('ok', false, 'code', 'NOT_IN_GUILD', 'error', 'NOT_IN_GUILD');
  end if;

  perform 1
    from public.guild_members gm
   where gm.guild_id = v_guild.id
     for update;

  select *
    into v_caller_gm
    from public.guild_members gm
   where gm.guild_id = v_guild.id
     and gm.character_id = v_caller_id
     and gm.status = 'joined';

  select count(*)::int
    into v_other_count
    from public.guild_members gm
   where gm.guild_id = v_guild.id
     and gm.status = 'joined'
     and gm.character_id <> v_caller_id;

  -- 최후 1인 해산 시 공용 창고 잔여 크로니아·아이템 보호
  if v_other_count = 0 then
    v_wh_cur := greatest(0, coalesce(v_guild.warehouse_cur, v_guild.vault_cur, 0));
    select count(*)::int
      into v_wh_items_cnt
      from public.guild_warehouse_items gwi
     where gwi.guild_id = v_guild.id
       and gwi.qty > 0;

    if v_wh_cur > 0 or v_wh_items_cnt > 0 then
      return jsonb_build_object(
        'ok', false,
        'code', 'WAREHOUSE_NOT_EMPTY',
        'error', 'WAREHOUSE_NOT_EMPTY',
        'warehouse_cur', v_wh_cur,
        'warehouse_item_count', v_wh_items_cnt
      );
    end if;

    delete from public.guild_members
     where guild_id = v_guild.id;

    update public.guilds
       set status = 'disbanded',
           leader_character_id = null,
           master_character_id = null,
           disbanded_at = v_now,
           updated_at = v_now
     where id = v_guild.id;

    insert into public.audit_log (rpc_name, actor_character_id, payload, ok)
    values (
      'api_guild_leave',
      v_caller_id,
      jsonb_build_object('guild_id', v_guild.id, 'disbanded', true, 'remaining_count', 0),
      true
    );

    return jsonb_build_object(
      'ok', true,
      'guild_id', v_guild.id,
      'disbanded', true,
      'new_leader_character_id', null,
      'remaining_count', 0
    );
  end if;

  -- 단원 제거 후 단장 탈퇴인 경우 최선임 간부('officer') -> 최선임 단원('member') 순 자동 위임
  delete from public.guild_members
   where guild_id = v_guild.id
     and character_id = v_caller_id;

  if v_caller_gm.role = 'leader' or v_guild.leader_character_id = v_caller_id or v_guild.leader_character_id is null then
    select gm.character_id
      into v_next_leader_id
      from public.guild_members gm
     where gm.guild_id = v_guild.id
       and gm.status = 'joined'
     order by
       (case when gm.role = 'officer' then 0 else 1 end) asc,
       gm.joined_at asc,
       gm.character_id asc
     limit 1;

    update public.guild_members
       set role = 'leader',
           rank = 'leader',
           updated_at = v_now
     where guild_id = v_guild.id
       and character_id = v_next_leader_id;

    update public.guilds
       set leader_character_id = v_next_leader_id,
           master_character_id = v_next_leader_id,
           updated_at = v_now
     where id = v_guild.id;

    v_final_leader_id := v_next_leader_id;
  else
    update public.guilds
       set updated_at = v_now
     where id = v_guild.id;

    v_final_leader_id := v_guild.leader_character_id;
  end if;

  insert into public.audit_log (rpc_name, actor_character_id, payload, ok)
  values (
    'api_guild_leave',
    v_caller_id,
    jsonb_build_object(
      'guild_id', v_guild.id,
      'disbanded', false,
      'new_leader_character_id', v_final_leader_id,
      'remaining_count', v_other_count
    ),
    true
  );

  return jsonb_build_object(
    'ok', true,
    'guild_id', v_guild.id,
    'disbanded', false,
    'new_leader_character_id', v_final_leader_id,
    'remaining_count', v_other_count
  );
end;
$$;

-- ----------------------------------------------------------------------------
-- 4) 서버 권위 결의단 공용 창고 RPC 3종 (403 직책 경계 + FOR UPDATE 직렬화)
-- ----------------------------------------------------------------------------

-- 4-1) api_guild_warehouse_list: 소속 단원 전용 공용 창고 조회 (외부인/미가입자 403 차단)
create or replace function public.api_guild_warehouse_list(
  p_session_token text,
  p_guild_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_token text := trim(coalesce(p_session_token, ''));
  v_token_hash text;
  v_caller_id uuid;
  v_membership record;
  v_items_json jsonb := '[]'::jsonb;
begin
  if v_token = '' then
    return jsonb_build_object('ok', false, 'code', 'INVALID_SESSION', 'error', 'INVALID_SESSION');
  end if;

  v_token_hash := encode(extensions.digest(convert_to(v_token, 'UTF8'), 'sha256'), 'hex');

  select s.character_id
    into v_caller_id
    from public.sessions s
    join public.characters c on c.id = s.character_id
   where s.token_hash = v_token_hash
     and s.expires_at > now()
     and c.deleted_at is null
   limit 1;

  if v_caller_id is null then
    return jsonb_build_object('ok', false, 'code', 'INVALID_SESSION', 'error', 'INVALID_SESSION');
  end if;

  select g.id as guild_id,
         g.name as guild_name,
         greatest(0, coalesce(g.warehouse_cur, g.vault_cur, 0)) as wh_cur,
         gm.role as my_role
    into v_membership
    from public.guild_members gm
    join public.guilds g on g.id = gm.guild_id
   where gm.character_id = v_caller_id
     and gm.status = 'joined'
     and g.status = 'active'
     and (p_guild_id is null or g.id = p_guild_id)
   limit 1;

  if not found then
    return jsonb_build_object(
      'ok', false,
      'status_code', 403,
      'code', 'FORBIDDEN_NOT_GUILD_MEMBER',
      'error', 'FORBIDDEN_NOT_GUILD_MEMBER'
    );
  end if;

  select coalesce(
           jsonb_agg(
             jsonb_build_object(
               'id', gwi.id,
               'item_id', gwi.item_id,
               'qty', gwi.qty,
               'enhance', gwi.enhance,
               'enchant', gwi.enhance,
               'equip_slot', gwi.equip_slot,
               'durability', gwi.durability,
               'deposited_by', gwi.deposited_by,
               'deposited_by_name', coalesce(dc.name, ''),
               'created_at', gwi.created_at,
               'updated_at', gwi.updated_at
             )
             order by gwi.created_at asc, gwi.id asc
           ),
           '[]'::jsonb
         )
    into v_items_json
    from public.guild_warehouse_items gwi
    left join public.characters dc on dc.id = gwi.deposited_by
   where gwi.guild_id = v_membership.guild_id
     and gwi.qty > 0;

  return jsonb_build_object(
    'ok', true,
    'guild_id', v_membership.guild_id,
    'my_role', v_membership.my_role,
    'warehouse_cur', v_membership.wh_cur,
    'items', v_items_json
  );
end;
$$;

-- 4-2) api_guild_warehouse_deposit: 전 직책 단원 입고 허용 (외부인 403 차단, 장착 장비 차단)
create or replace function public.api_guild_warehouse_deposit(
  p_session_token text,
  p_cur bigint default 0,
  p_items jsonb default '[]'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_token text := trim(coalesce(p_session_token, ''));
  v_token_hash text;
  v_caller_id uuid;
  v_guild public.guilds%rowtype;
  v_caller_char public.characters%rowtype;
  v_dep_cur bigint := coalesce(p_cur, 0);
  v_items_arg jsonb := coalesce(p_items, '[]'::jsonb);
  v_elem jsonb;
  v_req_row_id bigint;
  v_req_bag_slot smallint;
  v_req_item_id text;
  v_req_enhance int;
  v_req_qty int;
  v_ci public.character_items%rowtype;
  v_is_equip boolean;
  v_used_row_ids bigint[] := array[]::bigint[];
  v_used_bag_slots smallint[] := array[]::smallint[];
  v_plan jsonb := '[]'::jsonb;
  v_entry jsonb;
  v_existing_wh_id uuid;
  v_inserted_wh_id uuid;
  v_deposited_items jsonb := '[]'::jsonb;
  v_new_char_cur bigint;
  v_new_wh_cur bigint;
  v_now timestamptz := now();
begin
  if v_token = '' then
    return jsonb_build_object('ok', false, 'code', 'INVALID_SESSION', 'error', 'INVALID_SESSION');
  end if;

  v_token_hash := encode(extensions.digest(convert_to(v_token, 'UTF8'), 'sha256'), 'hex');

  select s.character_id
    into v_caller_id
    from public.sessions s
    join public.characters c on c.id = s.character_id
   where s.token_hash = v_token_hash
     and s.expires_at > v_now
     and c.deleted_at is null
   limit 1;

  if v_caller_id is null then
    return jsonb_build_object('ok', false, 'code', 'INVALID_SESSION', 'error', 'INVALID_SESSION');
  end if;

  -- 1) 소속 결의단 확인 및 guilds 행 FOR UPDATE 잠금 (외부인 403 차단)
  select g.*
    into v_guild
    from public.guild_members gm
    join public.guilds g on g.id = gm.guild_id
   where gm.character_id = v_caller_id
     and gm.status = 'joined'
     and g.status = 'active'
     for update of g;

  if not found then
    return jsonb_build_object(
      'ok', false,
      'status_code', 403,
      'code', 'FORBIDDEN_NOT_GUILD_MEMBER',
      'error', 'FORBIDDEN_NOT_GUILD_MEMBER'
    );
  end if;

  if v_dep_cur < 0 or v_dep_cur > 999999999 then
    return jsonb_build_object('ok', false, 'code', 'INVALID_AMOUNT', 'error', 'INVALID_AMOUNT');
  end if;

  if jsonb_typeof(v_items_arg) <> 'array' or jsonb_array_length(v_items_arg) > 20 then
    return jsonb_build_object('ok', false, 'code', 'INVALID_ITEMS', 'error', 'INVALID_ITEMS');
  end if;

  if v_dep_cur = 0 and jsonb_array_length(v_items_arg) = 0 then
    return jsonb_build_object('ok', false, 'code', 'EMPTY_TRANSACTION', 'error', 'EMPTY_TRANSACTION');
  end if;

  -- 2) 공용 창고 아이템 -> 호출자 캐릭터 -> 호출자 인벤토리 순서대로 FOR UPDATE 잠금
  perform 1
    from public.guild_warehouse_items gwi
   where gwi.guild_id = v_guild.id
   order by gwi.id asc
     for update;

  select *
    into v_caller_char
    from public.characters c
   where c.id = v_caller_id
     and c.deleted_at is null
     for update;

  if not found then
    return jsonb_build_object('ok', false, 'code', 'INVALID_SESSION', 'error', 'INVALID_SESSION');
  end if;

  if v_caller_char.cur < v_dep_cur then
    return jsonb_build_object(
      'ok', false,
      'code', 'INSUFFICIENT_CURRENCY',
      'error', 'INSUFFICIENT_CURRENCY',
      'available_cur', v_caller_char.cur,
      'requested_cur', v_dep_cur
    );
  end if;

  perform 1
    from public.character_items ci
   where ci.character_id = v_caller_id
   order by ci.id asc
     for update;

  for v_elem in select jsonb_array_elements(v_items_arg)
  loop
    if jsonb_typeof(v_elem) <> 'object' then
      return jsonb_build_object('ok', false, 'code', 'INVALID_ITEMS', 'error', 'INVALID_ITEMS');
    end if;

    v_req_row_id := null;
    if v_elem ? 'character_item_id' and jsonb_typeof(v_elem->'character_item_id') in ('number', 'string') then
      v_req_row_id := (v_elem->>'character_item_id')::bigint;
    elsif v_elem ? 'item_row_id' and jsonb_typeof(v_elem->'item_row_id') in ('number', 'string') then
      v_req_row_id := (v_elem->>'item_row_id')::bigint;
    elsif v_elem ? 'id' and jsonb_typeof(v_elem->'id') in ('number', 'string') and (v_elem->>'id') ~ '^\d+$' then
      v_req_row_id := (v_elem->>'id')::bigint;
    end if;

    v_req_bag_slot := null;
    if v_elem ? 'bag_slot' and jsonb_typeof(v_elem->'bag_slot') in ('number', 'string') then
      v_req_bag_slot := (v_elem->>'bag_slot')::smallint;
    end if;

    v_req_item_id := nullif(trim(coalesce(v_elem->>'item_id', '')), '');

    v_req_enhance := null;
    if v_elem ? 'enhance' and jsonb_typeof(v_elem->'enhance') = 'number' then
      v_req_enhance := (v_elem->>'enhance')::int;
    elsif v_elem ? 'enchant' and jsonb_typeof(v_elem->'enchant') = 'number' then
      v_req_enhance := (v_elem->>'enchant')::int;
    end if;

    v_req_qty := coalesce((v_elem->>'qty')::int, 1);
    if v_req_qty <= 0 or v_req_qty > 9999 then
      return jsonb_build_object('ok', false, 'code', 'INVALID_ITEM_QTY', 'error', 'INVALID_ITEM_QTY');
    end if;

    if v_req_row_id is not null then
      select *
        into v_ci
        from public.character_items ci
       where ci.id = v_req_row_id
         and ci.character_id = v_caller_id;

      if not found then
        return jsonb_build_object('ok', false, 'code', 'ITEM_NOT_OWNED', 'error', 'ITEM_NOT_OWNED');
      end if;

      if v_ci.equipped = true then
        return jsonb_build_object('ok', false, 'code', 'ITEM_EQUIPPED', 'error', 'ITEM_EQUIPPED', 'item_id', v_ci.item_id);
      end if;
    elsif v_req_bag_slot is not null then
      select *
        into v_ci
        from public.character_items ci
       where ci.character_id = v_caller_id
         and ci.equipped = false
         and ci.bag_slot = v_req_bag_slot
       order by ci.id asc
       limit 1;

      if not found then
        return jsonb_build_object('ok', false, 'code', 'ITEM_NOT_OWNED', 'error', 'ITEM_NOT_OWNED');
      end if;
    elsif v_req_item_id is not null then
      select *
        into v_ci
        from public.character_items ci
       where ci.character_id = v_caller_id
         and ci.equipped = false
         and coalesce(ci.bag_slot, 0) < 100
         and ci.item_id = v_req_item_id
         and (v_req_enhance is null or ci.enhance = v_req_enhance)
         and not (ci.id = any(v_used_row_ids))
       order by ci.bag_slot asc nulls last, ci.id asc
       limit 1;

      if not found then
        if exists (
          select 1
            from public.character_items eci
           where eci.character_id = v_caller_id
             and eci.equipped = true
             and eci.item_id = v_req_item_id
             and (v_req_enhance is null or eci.enhance = v_req_enhance)
        ) then
          return jsonb_build_object('ok', false, 'code', 'ITEM_EQUIPPED', 'error', 'ITEM_EQUIPPED', 'item_id', v_req_item_id);
        end if;
        return jsonb_build_object('ok', false, 'code', 'ITEM_NOT_OWNED', 'error', 'ITEM_NOT_OWNED', 'item_id', v_req_item_id);
      end if;
    else
      return jsonb_build_object('ok', false, 'code', 'INVALID_ITEMS', 'error', 'INVALID_ITEMS');
    end if;

    if coalesce(v_ci.bag_slot, 0) >= 100 then
      return jsonb_build_object('ok', false, 'code', 'ITEM_IN_WAREHOUSE', 'error', 'ITEM_IN_WAREHOUSE');
    end if;

    if v_ci.bound = true then
      return jsonb_build_object('ok', false, 'code', 'ITEM_BOUND', 'error', 'ITEM_BOUND');
    end if;

    if v_req_item_id is not null and v_ci.item_id <> v_req_item_id then
      return jsonb_build_object('ok', false, 'code', 'ITEM_MISMATCH', 'error', 'ITEM_MISMATCH');
    end if;

    if v_req_enhance is not null and v_ci.enhance <> v_req_enhance then
      return jsonb_build_object('ok', false, 'code', 'ITEM_MISMATCH', 'error', 'ITEM_MISMATCH');
    end if;

    if v_ci.qty < v_req_qty then
      return jsonb_build_object(
        'ok', false,
        'code', 'INSUFFICIENT_ITEM_QTY',
        'error', 'INSUFFICIENT_ITEM_QTY',
        'available_qty', v_ci.qty,
        'requested_qty', v_req_qty
      );
    end if;

    if v_ci.id = any(v_used_row_ids) or (v_ci.bag_slot is not null and v_ci.bag_slot = any(v_used_bag_slots)) then
      return jsonb_build_object('ok', false, 'code', 'DUPLICATE_DEPOSIT_ITEM', 'error', 'DUPLICATE_DEPOSIT_ITEM');
    end if;

    v_used_row_ids := array_append(v_used_row_ids, v_ci.id);
    if v_ci.bag_slot is not null then
      v_used_bag_slots := array_append(v_used_bag_slots, v_ci.bag_slot);
    end if;

    v_is_equip := (
      v_ci.equip_slot is not null
      or v_ci.enhance > 0
      or coalesce(v_ci.bag_slot, 0) between 50 and 99
    );

    v_plan := v_plan || jsonb_build_array(
      jsonb_build_object(
        'src_row_id', v_ci.id,
        'src_qty', v_ci.qty,
        'item_id', v_ci.item_id,
        'enhance', v_ci.enhance,
        'qty', v_req_qty,
        'equip_slot', v_ci.equip_slot,
        'durability', v_ci.durability,
        'is_equipment', v_is_equip
      )
    );
  end loop;

  -- 3) 호출자 크로니아·아이템 차감 및 공용 창고 원자적 입고
  v_new_char_cur := v_caller_char.cur - v_dep_cur;
  v_new_wh_cur := greatest(0, coalesce(v_guild.warehouse_cur, v_guild.vault_cur, 0)) + v_dep_cur;

  if v_dep_cur > 0 then
    update public.characters
       set cur = v_new_char_cur,
           updated_at = v_now
     where id = v_caller_id;

    update public.guilds
       set warehouse_cur = v_new_wh_cur,
           vault_cur = v_new_wh_cur,
           updated_at = v_now
     where id = v_guild.id;
  end if;

  for v_entry in select jsonb_array_elements(v_plan)
  loop
    if (v_entry->>'src_qty')::int = (v_entry->>'qty')::int then
      delete from public.character_items
       where id = (v_entry->>'src_row_id')::bigint
         and character_id = v_caller_id;
    else
      update public.character_items
         set qty = qty - (v_entry->>'qty')::int
       where id = (v_entry->>'src_row_id')::bigint
         and character_id = v_caller_id;
    end if;

    if (v_entry->>'is_equipment')::boolean then
      insert into public.guild_warehouse_items (
        guild_id,
        item_id,
        qty,
        enhance,
        equip_slot,
        durability,
        bound,
        deposited_by,
        meta,
        created_at,
        updated_at
      )
      values (
        v_guild.id,
        v_entry->>'item_id',
        (v_entry->>'qty')::int,
        (v_entry->>'enhance')::int,
        nullif(v_entry->>'equip_slot', ''),
        (v_entry->>'durability')::smallint,
        false,
        v_caller_id,
        jsonb_build_object(
          'is_equipment', true,
          'equip_slot', nullif(v_entry->>'equip_slot', '')
        ),
        v_now,
        v_now
      )
      returning id into v_inserted_wh_id;
    else
      select gwi.id
        into v_existing_wh_id
        from public.guild_warehouse_items gwi
       where gwi.guild_id = v_guild.id
         and gwi.item_id = (v_entry->>'item_id')
         and gwi.enhance = 0
         and gwi.equip_slot is null
         and not coalesce((gwi.meta->>'is_equipment')::boolean, false)
       order by gwi.created_at asc, gwi.id asc
       limit 1;

      if v_existing_wh_id is not null then
        update public.guild_warehouse_items
           set qty = qty + (v_entry->>'qty')::int,
               deposited_by = v_caller_id,
               updated_at = v_now
         where id = v_existing_wh_id
         returning id into v_inserted_wh_id;
      else
        insert into public.guild_warehouse_items (
          guild_id,
          item_id,
          qty,
          enhance,
          equip_slot,
          durability,
          bound,
          deposited_by,
          meta,
          created_at,
          updated_at
        )
        values (
          v_guild.id,
          v_entry->>'item_id',
          (v_entry->>'qty')::int,
          0,
          null,
          (v_entry->>'durability')::smallint,
          false,
          v_caller_id,
          jsonb_build_object('is_equipment', false),
          v_now,
          v_now
        )
        returning id into v_inserted_wh_id;
      end if;
    end if;

    v_deposited_items := v_deposited_items || jsonb_build_array(
      jsonb_build_object(
        'warehouse_item_id', v_inserted_wh_id,
        'item_id', v_entry->>'item_id',
        'qty', (v_entry->>'qty')::int,
        'enhance', (v_entry->>'enhance')::int
      )
    );
  end loop;

  insert into public.audit_log (rpc_name, actor_character_id, payload, ok)
  values (
    'api_guild_warehouse_deposit',
    v_caller_id,
    jsonb_build_object(
      'guild_id', v_guild.id,
      'deposited_cur', v_dep_cur,
      'warehouse_cur_after', v_new_wh_cur,
      'deposited_items', v_deposited_items
    ),
    true
  );

  return jsonb_build_object(
    'ok', true,
    'guild_id', v_guild.id,
    'deposited_cur', v_dep_cur,
    'character_cur_after', v_new_char_cur,
    'warehouse_cur', v_new_wh_cur,
    'deposited_items', v_deposited_items
  );
end;
$$;

-- 4-3) api_guild_warehouse_withdraw: 단장·간부('leader'/'officer') 전용 출고 (일반 단원/외부인 403 차단 + FOR UPDATE 직렬화)
create or replace function public.api_guild_warehouse_withdraw(
  p_session_token text,
  p_cur bigint default 0,
  p_items jsonb default '[]'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_token text := trim(coalesce(p_session_token, ''));
  v_token_hash text;
  v_caller_id uuid;
  v_guild public.guilds%rowtype;
  v_my_role text;
  v_caller_char public.characters%rowtype;
  v_wd_cur bigint := coalesce(p_cur, 0);
  v_items_arg jsonb := coalesce(p_items, '[]'::jsonb);
  v_cur_wh bigint := 0;
  v_elem jsonb;
  v_req_wh_id uuid;
  v_raw_id_str text;
  v_req_item_id text;
  v_req_enhance int;
  v_req_qty int;
  v_gwi public.guild_warehouse_items%rowtype;
  v_used_wh_ids uuid[] := array[]::uuid[];
  v_plan jsonb := '[]'::jsonb;
  v_entry jsonb;
  v_is_equip boolean;
  v_next_slot smallint;
  v_existing_stack_id bigint;
  v_withdrawn_items jsonb := '[]'::jsonb;
  v_new_wh_cur bigint;
  v_new_char_cur bigint;
  v_now timestamptz := now();
begin
  if v_token = '' then
    return jsonb_build_object('ok', false, 'code', 'INVALID_SESSION', 'error', 'INVALID_SESSION');
  end if;

  v_token_hash := encode(extensions.digest(convert_to(v_token, 'UTF8'), 'sha256'), 'hex');

  select s.character_id
    into v_caller_id
    from public.sessions s
    join public.characters c on c.id = s.character_id
   where s.token_hash = v_token_hash
     and s.expires_at > v_now
     and c.deleted_at is null
   limit 1;

  if v_caller_id is null then
    return jsonb_build_object('ok', false, 'code', 'INVALID_SESSION', 'error', 'INVALID_SESSION');
  end if;

  -- 1) 소속 결의단 확인 및 guilds 행 최우선 FOR UPDATE 잠금 (동시 출고 경쟁 직렬화)
  select g.*
    into v_guild
    from public.guild_members gm
    join public.guilds g on g.id = gm.guild_id
   where gm.character_id = v_caller_id
     and gm.status = 'joined'
     and g.status = 'active'
     for update of g;

  if not found then
    return jsonb_build_object(
      'ok', false,
      'status_code', 403,
      'code', 'FORBIDDEN_NOT_GUILD_MEMBER',
      'error', 'FORBIDDEN_NOT_GUILD_MEMBER'
    );
  end if;

  select gm.role
    into v_my_role
    from public.guild_members gm
   where gm.guild_id = v_guild.id
     and gm.character_id = v_caller_id
     and gm.status = 'joined'
     for update;

  if v_my_role not in ('leader', 'officer') then
    return jsonb_build_object(
      'ok', false,
      'status_code', 403,
      'code', 'FORBIDDEN_WAREHOUSE_ROLE',
      'error', 'FORBIDDEN_WAREHOUSE_ROLE'
    );
  end if;

  if v_wd_cur < 0 or v_wd_cur > 999999999 then
    return jsonb_build_object('ok', false, 'code', 'INVALID_AMOUNT', 'error', 'INVALID_AMOUNT');
  end if;

  if jsonb_typeof(v_items_arg) <> 'array' or jsonb_array_length(v_items_arg) > 20 then
    return jsonb_build_object('ok', false, 'code', 'INVALID_ITEMS', 'error', 'INVALID_ITEMS');
  end if;

  if v_wd_cur = 0 and jsonb_array_length(v_items_arg) = 0 then
    return jsonb_build_object('ok', false, 'code', 'EMPTY_TRANSACTION', 'error', 'EMPTY_TRANSACTION');
  end if;

  v_cur_wh := greatest(0, coalesce(v_guild.warehouse_cur, v_guild.vault_cur, 0));
  if v_cur_wh < v_wd_cur then
    return jsonb_build_object(
      'ok', false,
      'code', 'INSUFFICIENT_WAREHOUSE_CURRENCY',
      'error', 'INSUFFICIENT_WAREHOUSE_CURRENCY',
      'available_cur', v_cur_wh,
      'requested_cur', v_wd_cur
    );
  end if;

  -- 2) 공용 창고 아이템 -> 호출자 캐릭터 -> 호출자 인벤토리 순서대로 FOR UPDATE 잠금
  perform 1
    from public.guild_warehouse_items gwi
   where gwi.guild_id = v_guild.id
   order by gwi.id asc
     for update;

  for v_elem in select jsonb_array_elements(v_items_arg)
  loop
    if jsonb_typeof(v_elem) <> 'object' then
      return jsonb_build_object('ok', false, 'code', 'INVALID_ITEMS', 'error', 'INVALID_ITEMS');
    end if;

    v_req_wh_id := null;
    v_raw_id_str := nullif(trim(coalesce(v_elem->>'warehouse_item_id', v_elem->>'id', '')), '');
    if v_raw_id_str is not null and v_raw_id_str ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
      v_req_wh_id := v_raw_id_str::uuid;
    elsif v_raw_id_str is not null then
      return jsonb_build_object('ok', false, 'code', 'INSUFFICIENT_WAREHOUSE_ITEM', 'error', 'INSUFFICIENT_WAREHOUSE_ITEM');
    end if;

    v_req_item_id := nullif(trim(coalesce(v_elem->>'item_id', '')), '');

    v_req_enhance := null;
    if v_elem ? 'enhance' and jsonb_typeof(v_elem->'enhance') = 'number' then
      v_req_enhance := (v_elem->>'enhance')::int;
    elsif v_elem ? 'enchant' and jsonb_typeof(v_elem->'enchant') = 'number' then
      v_req_enhance := (v_elem->>'enchant')::int;
    end if;

    v_req_qty := coalesce((v_elem->>'qty')::int, 1);
    if v_req_qty <= 0 or v_req_qty > 9999 then
      return jsonb_build_object('ok', false, 'code', 'INVALID_ITEM_QTY', 'error', 'INVALID_ITEM_QTY');
    end if;

    if v_req_wh_id is not null then
      select *
        into v_gwi
        from public.guild_warehouse_items gwi
       where gwi.id = v_req_wh_id
         and gwi.guild_id = v_guild.id;

      if not found then
        return jsonb_build_object('ok', false, 'code', 'INSUFFICIENT_WAREHOUSE_ITEM', 'error', 'INSUFFICIENT_WAREHOUSE_ITEM');
      end if;
    elsif v_req_item_id is not null then
      select *
        into v_gwi
        from public.guild_warehouse_items gwi
       where gwi.guild_id = v_guild.id
         and gwi.item_id = v_req_item_id
         and (v_req_enhance is null or gwi.enhance = v_req_enhance)
         and gwi.qty > 0
         and not (gwi.id = any(v_used_wh_ids))
       order by gwi.created_at asc, gwi.id asc
       limit 1;

      if not found then
        return jsonb_build_object('ok', false, 'code', 'INSUFFICIENT_WAREHOUSE_ITEM', 'error', 'INSUFFICIENT_WAREHOUSE_ITEM');
      end if;
    else
      return jsonb_build_object('ok', false, 'code', 'INVALID_ITEMS', 'error', 'INVALID_ITEMS');
    end if;

    if v_req_item_id is not null and v_gwi.item_id <> v_req_item_id then
      return jsonb_build_object('ok', false, 'code', 'INSUFFICIENT_WAREHOUSE_ITEM', 'error', 'INSUFFICIENT_WAREHOUSE_ITEM');
    end if;

    if v_req_enhance is not null and v_gwi.enhance <> v_req_enhance then
      return jsonb_build_object('ok', false, 'code', 'INSUFFICIENT_WAREHOUSE_ITEM', 'error', 'INSUFFICIENT_WAREHOUSE_ITEM');
    end if;

    if v_gwi.qty < v_req_qty then
      return jsonb_build_object(
        'ok', false,
        'code', 'INSUFFICIENT_WAREHOUSE_ITEM',
        'error', 'INSUFFICIENT_WAREHOUSE_ITEM',
        'available_qty', v_gwi.qty,
        'requested_qty', v_req_qty
      );
    end if;

    if v_gwi.id = any(v_used_wh_ids) then
      return jsonb_build_object('ok', false, 'code', 'DUPLICATE_WITHDRAW_ITEM', 'error', 'DUPLICATE_WITHDRAW_ITEM');
    end if;

    v_used_wh_ids := array_append(v_used_wh_ids, v_gwi.id);

    v_is_equip := (
      v_gwi.equip_slot is not null
      or v_gwi.enhance > 0
      or coalesce((v_gwi.meta->>'is_equipment')::boolean, false)
    );

    v_plan := v_plan || jsonb_build_array(
      jsonb_build_object(
        'wh_id', v_gwi.id,
        'wh_qty', v_gwi.qty,
        'item_id', v_gwi.item_id,
        'enhance', v_gwi.enhance,
        'qty', v_req_qty,
        'equip_slot', v_gwi.equip_slot,
        'durability', v_gwi.durability,
        'is_equipment', v_is_equip
      )
    );
  end loop;

  select *
    into v_caller_char
    from public.characters c
   where c.id = v_caller_id
     and c.deleted_at is null
     for update;

  if not found then
    return jsonb_build_object('ok', false, 'code', 'INVALID_SESSION', 'error', 'INVALID_SESSION');
  end if;

  perform 1
    from public.character_items ci
   where ci.character_id = v_caller_id
   order by ci.id asc
     for update;

  -- 3) 서브트랜잭션 내 공용 창고 차감 및 호출자 인벤토리·크로니아 원자적 이전
  begin
    v_new_wh_cur := v_cur_wh - v_wd_cur;
    v_new_char_cur := v_caller_char.cur + v_wd_cur;

    if v_wd_cur > 0 then
      update public.guilds
         set warehouse_cur = v_new_wh_cur,
             vault_cur = v_new_wh_cur,
             updated_at = v_now
       where id = v_guild.id;

      update public.characters
         set cur = v_new_char_cur,
             updated_at = v_now
       where id = v_caller_id;
    end if;

    for v_entry in select jsonb_array_elements(v_plan)
    loop
      if (v_entry->>'wh_qty')::int = (v_entry->>'qty')::int then
        delete from public.guild_warehouse_items
         where id = (v_entry->>'wh_id')::uuid
           and guild_id = v_guild.id;
      else
        update public.guild_warehouse_items
           set qty = qty - (v_entry->>'qty')::int,
               updated_at = v_now
         where id = (v_entry->>'wh_id')::uuid
           and guild_id = v_guild.id;
      end if;

      if (v_entry->>'is_equipment')::boolean then
        select s::smallint
          into v_next_slot
          from generate_series(50, 99) as s
         where not exists (
                 select 1
                   from public.character_items rci
                  where rci.character_id = v_caller_id
                    and rci.equipped = false
                    and rci.bag_slot = s::smallint
               )
         order by s asc
         limit 1;

        if v_next_slot is null then
          raise exception 'RECEIVER_BAG_FULL' using errcode = 'P0001';
        end if;

        insert into public.character_items (
          character_id,
          item_id,
          enhance,
          qty,
          bag_slot,
          equip_slot,
          equipped,
          durability,
          bound
        )
        values (
          v_caller_id,
          v_entry->>'item_id',
          (v_entry->>'enhance')::smallint,
          (v_entry->>'qty')::int,
          v_next_slot,
          nullif(v_entry->>'equip_slot', ''),
          false,
          (v_entry->>'durability')::smallint,
          false
        );
      else
        select rci.id
          into v_existing_stack_id
          from public.character_items rci
         where rci.character_id = v_caller_id
           and rci.equipped = false
           and rci.equip_slot is null
           and rci.enhance = 0
           and rci.bound = false
           and coalesce(rci.bag_slot, 0) between 0 and 49
           and rci.item_id = (v_entry->>'item_id')
         order by rci.bag_slot asc nulls last, rci.id asc
         limit 1;

        if v_existing_stack_id is not null then
          update public.character_items
             set qty = qty + (v_entry->>'qty')::int
           where id = v_existing_stack_id;
        else
          select s::smallint
            into v_next_slot
            from generate_series(0, 49) as s
           where not exists (
                   select 1
                     from public.character_items rci
                    where rci.character_id = v_caller_id
                      and rci.equipped = false
                      and rci.bag_slot = s::smallint
                 )
           order by s asc
           limit 1;

          if v_next_slot is null then
            raise exception 'RECEIVER_BAG_FULL' using errcode = 'P0001';
          end if;

          insert into public.character_items (
            character_id,
            item_id,
            enhance,
            qty,
            bag_slot,
            equip_slot,
            equipped,
            durability,
            bound
          )
          values (
            v_caller_id,
            v_entry->>'item_id',
            0,
            (v_entry->>'qty')::int,
            v_next_slot,
            null,
            false,
            (v_entry->>'durability')::smallint,
            false
          );
        end if;
      end if;

      v_withdrawn_items := v_withdrawn_items || jsonb_build_array(
        jsonb_build_object(
          'warehouse_item_id', (v_entry->>'wh_id')::uuid,
          'item_id', v_entry->>'item_id',
          'qty', (v_entry->>'qty')::int,
          'enhance', (v_entry->>'enhance')::int
        )
      );
    end loop;

    insert into public.audit_log (rpc_name, actor_character_id, payload, ok)
    values (
      'api_guild_warehouse_withdraw',
      v_caller_id,
      jsonb_build_object(
        'guild_id', v_guild.id,
        'role', v_my_role,
        'withdrawn_cur', v_wd_cur,
        'warehouse_cur_after', v_new_wh_cur,
        'withdrawn_items', v_withdrawn_items
      ),
      true
    );
  exception
    when sqlstate 'P0001' then
      return jsonb_build_object(
        'ok', false,
        'code', 'RECEIVER_BAG_FULL',
        'error', 'RECEIVER_BAG_FULL'
      );
  end;

  return jsonb_build_object(
    'ok', true,
    'guild_id', v_guild.id,
    'withdrawn_cur', v_wd_cur,
    'character_cur_after', v_new_char_cur,
    'warehouse_cur', v_new_wh_cur,
    'withdrawn_items', v_withdrawn_items
  );
end;
$$;

-- ----------------------------------------------------------------------------
-- 5) RPC 실행 권한 설정: PUBLIC 회수 후 anon 및 authenticated 부여
-- ----------------------------------------------------------------------------
revoke all on function public.api_health() from public;
revoke all on function public.api_guild_get_state(text, uuid) from public;
revoke all on function public.api_guild_create(text, text, text) from public;
revoke all on function public.api_guild_join(text, uuid) from public;
revoke all on function public.api_guild_set_role(text, uuid, text) from public;
revoke all on function public.api_guild_leave(text) from public;
revoke all on function public.api_guild_warehouse_list(text, uuid) from public;
revoke all on function public.api_guild_warehouse_deposit(text, bigint, jsonb) from public;
revoke all on function public.api_guild_warehouse_withdraw(text, bigint, jsonb) from public;

grant execute on function public.api_health() to anon, authenticated;
grant execute on function public.api_guild_get_state(text, uuid) to anon, authenticated;
grant execute on function public.api_guild_create(text, text, text) to anon, authenticated;
grant execute on function public.api_guild_join(text, uuid) to anon, authenticated;
grant execute on function public.api_guild_set_role(text, uuid, text) to anon, authenticated;
grant execute on function public.api_guild_leave(text) to anon, authenticated;
grant execute on function public.api_guild_warehouse_list(text, uuid) to anon, authenticated;
grant execute on function public.api_guild_warehouse_deposit(text, bigint, jsonb) to anon, authenticated;
grant execute on function public.api_guild_warehouse_withdraw(text, bigint, jsonb) to anon, authenticated;
