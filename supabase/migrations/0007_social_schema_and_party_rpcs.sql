-- ============================================================================
-- 0007_social_schema_and_party_rpcs.sql
-- 발트라 연대기 Stage 4 (P4-1): 소셜 DB 스키마 멱등 보강 및 서버 권위 4인 파티 RPC 6종
-- - 기존 0001~0006 데이터를 보존하는 무파괴 멱등(Idempotent) SQL
-- - 모든 소셜 테이블 RLS 활성화 및 클라이언트 직접 쓰기 정책 0개 유지
-- - 모든 SECURITY DEFINER 함수에 SET search_path = public 명시
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1) 소셜 테이블 스키마·제약조건·인덱스 멱등 보강
-- ----------------------------------------------------------------------------

-- 1-A. parties: 활성 상태, 방 식별자, 최대 정원(기본 4명), 갱신 시각, FK ON DELETE 정비
alter table public.parties
  alter column room_code set default 'main';

alter table public.parties
  add column if not exists room_id text not null default 'main',
  add column if not exists status text not null default 'active',
  add column if not exists max_members smallint not null default 4,
  add column if not exists updated_at timestamptz not null default now();

update public.parties
   set room_id = coalesce(nullif(trim(room_code), ''), 'main')
 where room_id = 'main'
   and coalesce(nullif(trim(room_code), ''), 'main') <> 'main';

alter table public.parties
  drop constraint if exists parties_status_check;

alter table public.parties
  add constraint parties_status_check
  check (status in ('active', 'disbanded'));

alter table public.parties
  drop constraint if exists parties_max_members_check;

alter table public.parties
  add constraint parties_max_members_check
  check (max_members between 1 and 4);

alter table public.parties
  drop constraint if exists parties_leader_character_id_fkey;

alter table public.parties
  add constraint parties_leader_character_id_fkey
  foreign key (leader_character_id)
  references public.characters(id)
  on delete set null;

create index if not exists idx_parties_room_status
  on public.parties (room_id, status);

create index if not exists idx_parties_leader_character_id
  on public.parties (leader_character_id);

-- 1-B. party_members: (party_id, character_id) PK 유지, 무조건 단일 character_id 제약을
--      부분 유니크 인덱스(WHERE status = 'joined')로 전환해 다중 초대는 허용하되
--      동시 2개 이상 활성 파티 소속을 DB 레벨에서 원천 차단
alter table public.party_members
  drop constraint if exists party_members_character_id_key;

alter table public.party_members
  add column if not exists status text not null default 'joined',
  add column if not exists invited_by uuid references public.characters(id) on delete set null,
  add column if not exists updated_at timestamptz not null default now();

alter table public.party_members
  drop constraint if exists party_members_status_check;

alter table public.party_members
  add constraint party_members_status_check
  check (status in ('invited', 'joined'));

create unique index if not exists uq_party_members_active_joined
  on public.party_members (character_id)
  where status = 'joined';

create index if not exists idx_party_members_char_status
  on public.party_members (character_id, status);

create index if not exists idx_party_members_party_status_joined
  on public.party_members (party_id, status, joined_at);

-- 1-C. guilds / guild_members / guild_warehouse_items (결의단 및 공용 창고 사전 확보)
alter table public.guilds
  add column if not exists leader_character_id uuid references public.characters(id) on delete set null,
  add column if not exists notice text not null default '',
  add column if not exists max_members smallint not null default 10,
  add column if not exists updated_at timestamptz not null default now();

update public.guilds
   set leader_character_id = master_character_id
 where leader_character_id is null
   and master_character_id is not null;

alter table public.guilds
  drop constraint if exists guilds_master_character_id_fkey;

alter table public.guilds
  add constraint guilds_master_character_id_fkey
  foreign key (master_character_id)
  references public.characters(id)
  on delete set null;

alter table public.guilds
  drop constraint if exists guilds_vault_cur_check;

alter table public.guilds
  add constraint guilds_vault_cur_check
  check (vault_cur >= 0);

alter table public.guilds
  drop constraint if exists guilds_max_members_check;

alter table public.guilds
  add constraint guilds_max_members_check
  check (max_members between 1 and 20);

create unique index if not exists uq_guilds_room_lower_name
  on public.guilds (room_code, lower(name));

alter table public.guild_members
  add column if not exists role text not null default 'member',
  add column if not exists updated_at timestamptz not null default now();

alter table public.guild_members
  drop constraint if exists guild_members_rank_check;

alter table public.guild_members
  add constraint guild_members_rank_check
  check (rank in ('leader', 'master', 'officer', 'member'));

alter table public.guild_members
  drop constraint if exists guild_members_role_check;

alter table public.guild_members
  add constraint guild_members_role_check
  check (role in ('leader', 'master', 'officer', 'member'));

create unique index if not exists uq_guild_members_single_guild
  on public.guild_members (character_id);

create table if not exists public.guild_warehouse_items (
  id bigserial primary key,
  guild_id uuid not null references public.guilds(id) on delete cascade,
  slot_index smallint not null check (slot_index between 0 and 99),
  item_id text not null check (char_length(trim(item_id)) between 1 and 64),
  enhance smallint not null default 0 check (enhance between 0 and 15),
  qty int not null default 1 check (qty >= 0 and qty <= 9999),
  equip_slot text check (equip_slot in ('weapon', 'helm', 'armor', 'sub')),
  durability smallint not null default 100 check (durability between 0 and 200),
  bound boolean not null default false,
  deposited_by uuid references public.characters(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint uq_guild_warehouse_guild_slot unique (guild_id, slot_index)
);

create index if not exists idx_guild_warehouse_items_guild_id
  on public.guild_warehouse_items (guild_id);

create index if not exists idx_guild_warehouse_items_deposited_by
  on public.guild_warehouse_items (deposited_by);

-- 1-D. trades / trade_items: 2단계 잠금·상태값 및 음수 크로니아/수량 방지 제약
alter table public.trades
  alter column status set default 'pending';

alter table public.trades
  add column if not exists a_locked boolean not null default false,
  add column if not exists b_locked boolean not null default false,
  add column if not exists a_cur bigint not null default 0,
  add column if not exists b_cur bigint not null default 0,
  add column if not exists updated_at timestamptz not null default now();

alter table public.trades
  drop constraint if exists trades_status_check;

alter table public.trades
  add constraint trades_status_check
  check (status in ('pending', 'open', 'locked', 'completed', 'done', 'cancelled'));

alter table public.trades
  drop constraint if exists trades_non_negative_cur_check;

alter table public.trades
  add constraint trades_non_negative_cur_check
  check (a_cur >= 0 and b_cur >= 0);

alter table public.trades
  drop constraint if exists trades_a_character_id_fkey;

alter table public.trades
  add constraint trades_a_character_id_fkey
  foreign key (a_character_id)
  references public.characters(id)
  on delete cascade;

alter table public.trades
  drop constraint if exists trades_b_character_id_fkey;

alter table public.trades
  add constraint trades_b_character_id_fkey
  foreign key (b_character_id)
  references public.characters(id)
  on delete cascade;

alter table public.trade_items
  add column if not exists item_id text,
  add column if not exists enhance smallint not null default 0,
  add column if not exists equip_slot text,
  add column if not exists durability smallint not null default 100,
  add column if not exists bound boolean not null default false,
  add column if not exists created_at timestamptz not null default now();

alter table public.trade_items
  drop constraint if exists trade_items_from_character_id_fkey;

alter table public.trade_items
  add constraint trade_items_from_character_id_fkey
  foreign key (from_character_id)
  references public.characters(id)
  on delete cascade;

alter table public.trade_items
  drop constraint if exists trade_items_item_row_id_fkey;

alter table public.trade_items
  add constraint trade_items_item_row_id_fkey
  foreign key (item_row_id)
  references public.character_items(id)
  on delete set null;

alter table public.trade_items
  drop constraint if exists trade_items_qty_non_negative_check;

alter table public.trade_items
  add constraint trade_items_qty_non_negative_check
  check (qty >= 0);

alter table public.trade_items
  drop constraint if exists trade_items_cur_non_negative_check;

alter table public.trade_items
  add constraint trade_items_cur_non_negative_check
  check (cur_amount >= 0);

alter table public.trade_items
  drop constraint if exists trade_items_enhance_check;

alter table public.trade_items
  add constraint trade_items_enhance_check
  check (enhance between 0 and 15);

-- 1-E. mails / mail_items: 단일 수령 타임스탬프(claimed_at) 및 음수 방지 제약
alter table public.mails
  add column if not exists status text not null default 'pending',
  add column if not exists updated_at timestamptz not null default now();

alter table public.mails
  drop constraint if exists mails_status_check;

alter table public.mails
  add constraint mails_status_check
  check (status in ('pending', 'locked', 'completed', 'cancelled'));

alter table public.mails
  drop constraint if exists mails_cur_amount_check;

alter table public.mails
  add constraint mails_cur_amount_check
  check (cur_amount >= 0);

alter table public.mails
  drop constraint if exists mails_from_character_id_fkey;

alter table public.mails
  add constraint mails_from_character_id_fkey
  foreign key (from_character_id)
  references public.characters(id)
  on delete set null;

alter table public.mails
  drop constraint if exists mails_to_character_id_fkey;

alter table public.mails
  add constraint mails_to_character_id_fkey
  foreign key (to_character_id)
  references public.characters(id)
  on delete cascade;

alter table public.mail_items
  alter column item_row_id drop not null;

alter table public.mail_items
  add column if not exists item_id text,
  add column if not exists enhance smallint not null default 0,
  add column if not exists qty int not null default 1,
  add column if not exists equip_slot text,
  add column if not exists durability smallint not null default 100,
  add column if not exists bound boolean not null default false,
  add column if not exists created_at timestamptz not null default now();

alter table public.mail_items
  drop constraint if exists mail_items_item_row_id_fkey;

alter table public.mail_items
  add constraint mail_items_item_row_id_fkey
  foreign key (item_row_id)
  references public.character_items(id)
  on delete set null;

alter table public.mail_items
  drop constraint if exists mail_items_qty_non_negative_check;

alter table public.mail_items
  add constraint mail_items_qty_non_negative_check
  check (qty >= 0);

alter table public.mail_items
  drop constraint if exists mail_items_enhance_check;

alter table public.mail_items
  add constraint mail_items_enhance_check
  check (enhance between 0 and 15);

-- 1-F. alignments: alignment_score(0..1000) 보강 및 기존 value 컬럼 양방향 동기화 트리거
alter table public.alignments
  add column if not exists alignment_score integer not null default 500;

update public.alignments
   set alignment_score = coalesce(value, 500)
 where alignment_score is distinct from coalesce(value, 500);

alter table public.alignments
  drop constraint if exists alignments_score_check;

alter table public.alignments
  add constraint alignments_score_check
  check (alignment_score between 0 and 1000);

create or replace function public.trg_sync_alignments_score()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if tg_op = 'INSERT' then
    if new.alignment_score is not null and new.alignment_score <> 500 and (new.value is null or new.value = 500) then
      new.value := new.alignment_score;
    else
      new.value := coalesce(new.value, new.alignment_score, 500);
      new.alignment_score := new.value;
    end if;
  else
    if new.alignment_score is distinct from old.alignment_score and new.value is not distinct from old.value then
      new.value := new.alignment_score;
    elsif new.value is distinct from old.value then
      new.alignment_score := new.value;
    end if;
  end if;

  new.value := least(1000, greatest(0, coalesce(new.value, 500)));
  new.alignment_score := new.value;
  new.updated_at := coalesce(new.updated_at, now());
  return new;
end;
$$;

revoke all on function public.trg_sync_alignments_score() from public, anon, authenticated;

drop trigger if exists trg_alignments_sync_score on public.alignments;
create trigger trg_alignments_sync_score
  before insert or update on public.alignments
  for each row
  execute function public.trg_sync_alignments_score();

-- 1-G. 모든 소셜 테이블 직접 권한 회수 및 RLS 활성화 (클라이언트 직접 쓰기 정책 0건)
revoke all on table
  public.parties,
  public.party_members,
  public.guilds,
  public.guild_members,
  public.guild_warehouse_items,
  public.trades,
  public.trade_items,
  public.mails,
  public.mail_items,
  public.alignments,
  public.audit_log
from public, anon, authenticated;

revoke all on sequence
  public.guild_warehouse_items_id_seq,
  public.trade_items_id_seq,
  public.mail_items_id_seq,
  public.audit_log_id_seq
from public, anon, authenticated;

alter table public.parties enable row level security;
alter table public.party_members enable row level security;
alter table public.guilds enable row level security;
alter table public.guild_members enable row level security;
alter table public.guild_warehouse_items enable row level security;
alter table public.trades enable row level security;
alter table public.trade_items enable row level security;
alter table public.mails enable row level security;
alter table public.mail_items enable row level security;
alter table public.alignments enable row level security;
alter table public.audit_log enable row level security;

-- ----------------------------------------------------------------------------
-- 2) Lv.1~40 경험치 요구량 계산 보조 함수 (Stage 3 rules.js calcExpNeeded 100% 일치)
-- ----------------------------------------------------------------------------
create or replace function public.calc_level_exp_needed(p_level integer)
returns bigint
language sql
immutable
set search_path = public
as $$
  select floor(
    110.0
    * power(least(40, greatest(1, coalesce(p_level, 1)))::numeric, 2.35)
    * (
      case
        when least(40, greatest(1, coalesce(p_level, 1))) >= 20
          then 1.0 + (least(40, greatest(1, coalesce(p_level, 1))) - 19)::numeric * 0.06
        else 1.0
      end
    )
  )::bigint;
$$;

revoke all on function public.calc_level_exp_needed(integer) from public, anon, authenticated;

-- ----------------------------------------------------------------------------
-- 3) api_health 버전 갱신 (SET search_path = public)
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
    'schema_version', '0007_social_schema_and_party_rpcs'
  );
end;
$$;

-- ----------------------------------------------------------------------------
-- 4) 서버 권위 4인 파티 RPC 6종 (SECURITY DEFINER + SET search_path = public)
-- ----------------------------------------------------------------------------

-- 4-1) api_party_get_state: 활성 파티·파티원·받은 초대 목록 조회
create or replace function public.api_party_get_state(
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

  v_token_hash := encode(extensions.digest(convert_to(v_token, 'UTF8'), 'sha256'), 'hex');

  select c.id, c.room_code, c.name, c.class_id, c.level
    into v_caller
    from public.sessions s
    join public.characters c on c.id = s.character_id
   where s.token_hash = v_token_hash
     and s.expires_at > now()
     and c.deleted_at is null
   limit 1;

  if not found then
    return jsonb_build_object('ok', false, 'code', 'INVALID_SESSION', 'error', 'Invalid or expired session token');
  end if;

  -- 현재 소속 활성 파티 조회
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

  -- 본인이 받은 활성 파티 초대 목록 조회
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

-- 4-2) api_party_create: 신규 4인 파티 생성 및 파티장 즉시 joined 등록
create or replace function public.api_party_create(
  p_session_token text,
  p_room_id text default 'main'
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
  v_existing_party_id uuid;
  v_clean_room text;
  v_party_id uuid;
  v_now timestamptz := now();
begin
  if v_token = '' then
    return jsonb_build_object('ok', false, 'code', 'INVALID_SESSION', 'error', 'Invalid or expired session token');
  end if;

  v_token_hash := encode(extensions.digest(convert_to(v_token, 'UTF8'), 'sha256'), 'hex');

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

  -- 동일 캐릭터 동시 생성/수락 레이스 방지
  perform 1
    from public.characters c
   where c.id = v_caller.id
     for update;

  -- 이미 해산된 파티에 남아 있는 잔여 멤버 레코드 정리
  delete from public.party_members pm
   using public.parties p
   where pm.party_id = p.id
     and pm.character_id = v_caller.id
     and p.status = 'disbanded';

  select p.id
    into v_existing_party_id
    from public.party_members pm
    join public.parties p on p.id = pm.party_id
   where pm.character_id = v_caller.id
     and pm.status = 'joined'
     and p.status = 'active'
   limit 1;

  if v_existing_party_id is not null then
    return jsonb_build_object(
      'ok', false,
      'code', 'ALREADY_IN_PARTY',
      'party_id', v_existing_party_id,
      'error', 'Character is already in an active party'
    );
  end if;

  v_clean_room := nullif(trim(coalesce(p_room_id, '')), '');
  if v_clean_room is null or v_clean_room = 'main' then
    v_clean_room := v_caller.room_code;
  end if;
  v_clean_room := left(v_clean_room, 32);

  insert into public.parties (
    room_code,
    room_id,
    leader_character_id,
    status,
    max_members,
    created_at,
    updated_at
  )
  values (
    v_caller.room_code,
    v_clean_room,
    v_caller.id,
    'active',
    4,
    v_now,
    v_now
  )
  returning id into v_party_id;

  insert into public.party_members (
    party_id,
    character_id,
    status,
    invited_by,
    joined_at,
    updated_at
  )
  values (
    v_party_id,
    v_caller.id,
    'joined',
    v_caller.id,
    v_now,
    v_now
  );

  insert into public.audit_log (rpc_name, actor_character_id, payload, ok)
  values (
    'api_party_create',
    v_caller.id,
    jsonb_build_object('party_id', v_party_id, 'room_id', v_clean_room),
    true
  );

  return public.api_party_get_state(v_token) || jsonb_build_object('party_id', v_party_id);
end;
$$;

-- 4-3) api_party_invite: 파티장 전용 파티 초대 (정원 4인 초과 시 PARTY_FULL 반환)
create or replace function public.api_party_invite(
  p_session_token text,
  p_target_character_id uuid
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
  v_party public.parties%rowtype;
  v_target record;
  v_joined_count int := 0;
  v_target_party_id uuid;
  v_now timestamptz := now();
begin
  if v_token = '' then
    return jsonb_build_object('ok', false, 'code', 'INVALID_SESSION', 'error', 'Invalid or expired session token');
  end if;

  if p_target_character_id is null then
    return jsonb_build_object('ok', false, 'code', 'INVALID_TARGET', 'error', 'Target character id is required');
  end if;

  v_token_hash := encode(extensions.digest(convert_to(v_token, 'UTF8'), 'sha256'), 'hex');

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

  if p_target_character_id = v_caller.id then
    return jsonb_build_object('ok', false, 'code', 'CANNOT_INVITE_SELF', 'error', 'Cannot invite yourself');
  end if;

  select p.*
    into v_party
    from public.party_members pm
    join public.parties p on p.id = pm.party_id
   where pm.character_id = v_caller.id
     and pm.status = 'joined'
     and p.status = 'active'
     for update of p;

  if not found then
    return jsonb_build_object('ok', false, 'code', 'NOT_IN_PARTY', 'error', 'Caller is not in an active party');
  end if;

  if v_party.leader_character_id is distinct from v_caller.id then
    return jsonb_build_object('ok', false, 'code', 'NOT_PARTY_LEADER', 'error', 'Only the party leader can invite members');
  end if;

  select count(*)::int
    into v_joined_count
    from public.party_members pm
   where pm.party_id = v_party.id
     and pm.status = 'joined';

  if v_joined_count >= coalesce(v_party.max_members, 4) then
    return jsonb_build_object(
      'ok', false,
      'code', 'PARTY_FULL',
      'party_id', v_party.id,
      'joined_count', v_joined_count,
      'max_members', coalesce(v_party.max_members, 4),
      'error', 'Party has reached maximum capacity (4)'
    );
  end if;

  select c.id, c.room_code, c.name, c.class_id, c.level
    into v_target
    from public.characters c
   where c.id = p_target_character_id
     and c.deleted_at is null
   limit 1;

  if not found or v_target.room_code <> v_caller.room_code then
    return jsonb_build_object('ok', false, 'code', 'TARGET_NOT_FOUND', 'error', 'Target character not found in room');
  end if;

  select pm.party_id
    into v_target_party_id
    from public.party_members pm
    join public.parties p on p.id = pm.party_id
   where pm.character_id = v_target.id
     and pm.status = 'joined'
     and p.status = 'active'
   limit 1;

  if v_target_party_id is not null then
    if v_target_party_id = v_party.id then
      return jsonb_build_object('ok', false, 'code', 'ALREADY_PARTY_MEMBER', 'error', 'Target is already in this party');
    end if;
    return jsonb_build_object('ok', false, 'code', 'TARGET_ALREADY_IN_PARTY', 'error', 'Target is already in another party');
  end if;

  insert into public.party_members (
    party_id,
    character_id,
    status,
    invited_by,
    joined_at,
    updated_at
  )
  values (
    v_party.id,
    v_target.id,
    'invited',
    v_caller.id,
    v_now,
    v_now
  )
  on conflict (party_id, character_id)
  do update set
    status = 'invited',
    invited_by = excluded.invited_by,
    updated_at = excluded.updated_at
  where public.party_members.status <> 'joined';

  update public.parties
     set updated_at = v_now
   where id = v_party.id;

  insert into public.audit_log (rpc_name, actor_character_id, payload, ok)
  values (
    'api_party_invite',
    v_caller.id,
    jsonb_build_object('party_id', v_party.id, 'target_character_id', v_target.id),
    true
  );

  return jsonb_build_object(
    'ok', true,
    'party_id', v_party.id,
    'invited_character_id', v_target.id,
    'invited_name', v_target.name,
    'status', 'invited',
    'joined_count', v_joined_count,
    'max_members', coalesce(v_party.max_members, 4)
  );
end;
$$;

-- 4-4) api_party_accept: 파티 행 FOR UPDATE 잠금 기반 초대 수락 및 4인 초과 차단
create or replace function public.api_party_accept(
  p_session_token text,
  p_party_id uuid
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
  v_party public.parties%rowtype;
  v_invite public.party_members%rowtype;
  v_existing_party_id uuid;
  v_joined_count int := 0;
  v_now timestamptz := now();
begin
  if v_token = '' then
    return jsonb_build_object('ok', false, 'code', 'INVALID_SESSION', 'error', 'Invalid or expired session token');
  end if;

  if p_party_id is null then
    return jsonb_build_object('ok', false, 'code', 'INVALID_PARTY', 'error', 'Party id is required');
  end if;

  v_token_hash := encode(extensions.digest(convert_to(v_token, 'UTF8'), 'sha256'), 'hex');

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

  -- 락 계층: parties -> characters 순으로 고정하여 데드락 원천 방지
  select *
    into v_party
    from public.parties p
   where p.id = p_party_id
     for update;

  if not found or v_party.status <> 'active' then
    return jsonb_build_object('ok', false, 'code', 'PARTY_NOT_ACTIVE', 'error', 'Party does not exist or is disbanded');
  end if;

  if v_party.room_code <> v_caller.room_code then
    return jsonb_build_object('ok', false, 'code', 'ROOM_MISMATCH', 'error', 'Cannot join a party in another room');
  end if;

  perform 1
    from public.characters c
   where c.id = v_caller.id
     for update;

  -- 해산된 파티의 잔여 레코드 정리
  delete from public.party_members pm
   using public.parties p
   where pm.party_id = p.id
     and pm.character_id = v_caller.id
     and p.status = 'disbanded';

  select pm.party_id
    into v_existing_party_id
    from public.party_members pm
    join public.parties p on p.id = pm.party_id
   where pm.character_id = v_caller.id
     and pm.status = 'joined'
     and p.status = 'active'
   limit 1;

  if v_existing_party_id is not null then
    if v_existing_party_id = p_party_id then
      return jsonb_build_object('ok', false, 'code', 'ALREADY_JOINED', 'party_id', p_party_id, 'error', 'Already joined this party');
    end if;
    return jsonb_build_object('ok', false, 'code', 'ALREADY_IN_PARTY', 'party_id', v_existing_party_id, 'error', 'Already in another active party');
  end if;

  select *
    into v_invite
    from public.party_members pm
   where pm.party_id = p_party_id
     and pm.character_id = v_caller.id
     and pm.status = 'invited'
     for update;

  if not found then
    return jsonb_build_object('ok', false, 'code', 'INVITE_NOT_FOUND', 'error', 'No valid invitation found for this party');
  end if;

  select count(*)::int
    into v_joined_count
    from public.party_members pm
   where pm.party_id = p_party_id
     and pm.status = 'joined';

  if v_joined_count >= coalesce(v_party.max_members, 4) then
    return jsonb_build_object(
      'ok', false,
      'code', 'PARTY_FULL',
      'party_id', p_party_id,
      'joined_count', v_joined_count,
      'max_members', coalesce(v_party.max_members, 4),
      'error', 'Party has reached maximum capacity (4)'
    );
  end if;

  update public.party_members
     set status = 'joined',
         joined_at = v_now,
         updated_at = v_now
   where party_id = p_party_id
     and character_id = v_caller.id;

  -- 다른 파티로부터 받은 미수락 초대는 자동 정리
  delete from public.party_members
   where character_id = v_caller.id
     and status = 'invited'
     and party_id <> p_party_id;

  update public.parties
     set updated_at = v_now
   where id = p_party_id;

  insert into public.audit_log (rpc_name, actor_character_id, payload, ok)
  values (
    'api_party_accept',
    v_caller.id,
    jsonb_build_object('party_id', p_party_id, 'joined_count', v_joined_count + 1),
    true
  );

  return public.api_party_get_state(v_token)
    || jsonb_build_object('party_id', p_party_id, 'joined_count', v_joined_count + 1);
end;
$$;

-- 4-5) api_party_leave: 파티 탈퇴, 파티장 자동 위임(최초 합류자 순) 및 0인 해산
create or replace function public.api_party_leave(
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
  v_caller record;
  v_party public.parties%rowtype;
  v_next_leader_id uuid := null;
  v_final_leader_id uuid := null;
  v_remaining_count int := 0;
  v_disbanded boolean := false;
  v_now timestamptz := now();
begin
  if v_token = '' then
    return jsonb_build_object('ok', false, 'code', 'INVALID_SESSION', 'error', 'Invalid or expired session token');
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
    return jsonb_build_object('ok', false, 'code', 'INVALID_SESSION', 'error', 'Invalid or expired session token');
  end if;

  select p.*
    into v_party
    from public.party_members pm
    join public.parties p on p.id = pm.party_id
   where pm.character_id = v_caller.id
     and pm.status = 'joined'
     and p.status = 'active'
     for update of p;

  if not found then
    return jsonb_build_object('ok', false, 'code', 'NOT_IN_PARTY', 'error', 'Caller is not in an active party');
  end if;

  delete from public.party_members
   where party_id = v_party.id
     and character_id = v_caller.id;

  select pm.character_id
    into v_next_leader_id
    from public.party_members pm
   where pm.party_id = v_party.id
     and pm.status = 'joined'
   order by pm.joined_at asc, pm.character_id asc
   limit 1;

  if v_next_leader_id is null then
    v_disbanded := true;
    v_final_leader_id := null;
    v_remaining_count := 0;

    delete from public.party_members
     where party_id = v_party.id;

    update public.parties
       set status = 'disbanded',
           leader_character_id = null,
           dissolved_at = v_now,
           updated_at = v_now
     where id = v_party.id;
  else
    select count(*)::int
      into v_remaining_count
      from public.party_members pm
     where pm.party_id = v_party.id
       and pm.status = 'joined';

    v_final_leader_id := case
      when v_party.leader_character_id = v_caller.id or v_party.leader_character_id is null
        then v_next_leader_id
      else v_party.leader_character_id
    end;

    update public.parties
       set leader_character_id = v_final_leader_id,
           updated_at = v_now
     where id = v_party.id;
  end if;

  insert into public.audit_log (rpc_name, actor_character_id, payload, ok)
  values (
    'api_party_leave',
    v_caller.id,
    jsonb_build_object(
      'party_id', v_party.id,
      'disbanded', v_disbanded,
      'new_leader_character_id', v_final_leader_id,
      'remaining_count', v_remaining_count
    ),
    true
  );

  return jsonb_build_object(
    'ok', true,
    'party_id', v_party.id,
    'disbanded', v_disbanded,
    'new_leader_character_id', v_final_leader_id,
    'remaining_count', v_remaining_count
  );
end;
$$;

-- 4-6) api_party_distribute_exp: PK 오름차순 FOR UPDATE 잠금 + 협동 보너스(100~130%) N등분 원자 분배
create or replace function public.api_party_distribute_exp(
  p_session_token text,
  p_base_exp integer,
  p_monster_id text default null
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
  v_party public.parties%rowtype;
  v_clean_monster text := nullif(trim(coalesce(p_monster_id, '')), '');
  v_member_ids uuid[];
  v_member_count int := 0;
  v_bonus_pct int := 100;
  v_share_exp bigint := 0;
  v_member record;
  v_new_level smallint;
  v_new_exp bigint;
  v_applied_exp bigint;
  v_needed bigint;
  v_enhance_sum int;
  v_new_power int;
  v_distributions jsonb := '[]'::jsonb;
  v_now timestamptz := now();
begin
  if v_token = '' then
    return jsonb_build_object('ok', false, 'code', 'INVALID_SESSION', 'error', 'Invalid or expired session token');
  end if;

  if p_base_exp is null or p_base_exp <= 0 then
    return jsonb_build_object('ok', false, 'code', 'INVALID_EXP', 'error', 'p_base_exp must be a positive integer');
  end if;

  -- 비정상 과다 입력 방어 가드 (최상위 보스 잿불왕 무덤군주 기준 7,800 EXP; 단일 처치 안전 상한 100,000)
  if p_base_exp > 100000 then
    return jsonb_build_object('ok', false, 'code', 'EXP_CAP_EXCEEDED', 'error', 'p_base_exp exceeds maximum allowed single-kill cap (100000)');
  end if;

  if v_clean_monster is not null and char_length(v_clean_monster) > 64 then
    return jsonb_build_object('ok', false, 'code', 'INVALID_MONSTER_ID', 'error', 'p_monster_id is too long');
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
    return jsonb_build_object('ok', false, 'code', 'INVALID_SESSION', 'error', 'Invalid or expired session token');
  end if;

  -- 1) 파티 행 FOR UPDATE 잠금
  select p.*
    into v_party
    from public.party_members pm
    join public.parties p on p.id = pm.party_id
   where pm.character_id = v_caller.id
     and pm.status = 'joined'
     and p.status = 'active'
     for update of p;

  if not found then
    return jsonb_build_object('ok', false, 'code', 'NOT_IN_PARTY', 'error', 'Caller is not in an active party');
  end if;

  -- 2) 활성 joined 멤버(최대 4인) ID를 PK 오름차순으로 확정
  select array_agg(c.id order by c.id asc)
    into v_member_ids
    from public.party_members pm
    join public.characters c on c.id = pm.character_id
   where pm.party_id = v_party.id
     and pm.status = 'joined'
     and c.deleted_at is null;

  v_member_count := coalesce(array_length(v_member_ids, 1), 0);

  if v_member_count < 1 or v_member_count > 4 then
    return jsonb_build_object('ok', false, 'code', 'INVALID_PARTY_SIZE', 'member_count', v_member_count);
  end if;

  -- 3) 협동 보너스: 1인 100%, 2인 110%, 3인 120%, 4인 130% 후 N등분 floor (최소 1 EXP 보장)
  v_bonus_pct := 100 + (v_member_count - 1) * 10;
  v_share_exp := greatest(
    1::bigint,
    floor(((p_base_exp::numeric * v_bonus_pct::numeric) / 100.0) / v_member_count::numeric)::bigint
  );

  -- 4) 소속 파티원 characters 행을 PK 오름차순 FOR UPDATE로 잠금 및 Lv.40 곡선 기반 원자적 가산
  for v_member in
    select c.*
      from public.characters c
     where c.id = any(v_member_ids)
       and c.deleted_at is null
     order by c.id asc
       for update
  loop
    v_new_level := least(40, greatest(1, coalesce(v_member.level, 1)))::smallint;
    v_new_exp := greatest(0::bigint, coalesce(v_member.exp, 0));

    if v_new_level >= 40 then
      v_new_level := 40;
      v_applied_exp := 0;
    else
      v_applied_exp := v_share_exp;
      v_new_exp := v_new_exp + v_share_exp;

      loop
        exit when v_new_level >= 40;
        v_needed := public.calc_level_exp_needed(v_new_level::integer);
        exit when v_new_exp < v_needed;
        v_new_exp := v_new_exp - v_needed;
        v_new_level := (v_new_level + 1)::smallint;
      end loop;

      if v_new_level >= 40 then
        v_new_level := 40;
        v_new_exp := 0;
      end if;
    end if;

    select coalesce(sum(ci.enhance), 0)::int
      into v_enhance_sum
      from public.character_items ci
     where ci.character_id = v_member.id
       and ci.equipped = true;

    v_new_power := (v_new_level::int * 120) + (v_enhance_sum * 45);

    update public.characters
       set level = v_new_level,
           exp = v_new_exp,
           power_score = v_new_power,
           updated_at = v_now
     where id = v_member.id;

    v_distributions := v_distributions || jsonb_build_array(
      jsonb_build_object(
        'character_id', v_member.id,
        'name', v_member.name,
        'before_level', v_member.level,
        'before_exp', v_member.exp,
        'gained_exp', v_applied_exp,
        'exp_share', v_share_exp,
        'after_level', v_new_level,
        'after_exp', v_new_exp,
        'power_score', v_new_power
      )
    );
  end loop;

  insert into public.audit_log (rpc_name, actor_character_id, payload, ok)
  values (
    'api_party_distribute_exp',
    v_caller.id,
    jsonb_build_object(
      'party_id', v_party.id,
      'monster_id', v_clean_monster,
      'base_exp', p_base_exp,
      'member_count', v_member_count,
      'bonus_pct', v_bonus_pct,
      'exp_per_member', v_share_exp
    ),
    true
  );

  return jsonb_build_object(
    'ok', true,
    'party_id', v_party.id,
    'monster_id', v_clean_monster,
    'base_exp', p_base_exp,
    'member_count', v_member_count,
    'bonus_pct', v_bonus_pct,
    'exp_per_member', v_share_exp,
    'distributions', v_distributions
  );
end;
$$;

-- ----------------------------------------------------------------------------
-- 5) RPC 실행 권한 설정: PUBLIC 회수 후 anon 및 authenticated 부여
-- ----------------------------------------------------------------------------
revoke all on function public.api_health() from public;
revoke all on function public.api_party_get_state(text) from public;
revoke all on function public.api_party_create(text, text) from public;
revoke all on function public.api_party_invite(text, uuid) from public;
revoke all on function public.api_party_accept(text, uuid) from public;
revoke all on function public.api_party_leave(text) from public;
revoke all on function public.api_party_distribute_exp(text, integer, text) from public;

grant execute on function public.api_health() to anon, authenticated;
grant execute on function public.api_party_get_state(text) to anon, authenticated;
grant execute on function public.api_party_create(text, text) to anon, authenticated;
grant execute on function public.api_party_invite(text, uuid) to anon, authenticated;
grant execute on function public.api_party_accept(text, uuid) to anon, authenticated;
grant execute on function public.api_party_leave(text) to anon, authenticated;
grant execute on function public.api_party_distribute_exp(text, integer, text) to anon, authenticated;
