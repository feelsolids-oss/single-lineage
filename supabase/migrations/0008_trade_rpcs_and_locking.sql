-- ============================================================================
-- 0008_trade_rpcs_and_locking.sql
-- 발트라 연대기 Stage 4 (P4-2): 행 잠금(FOR UPDATE) 및 동시성 안전 기반 1:1 거래 RPC 6종
-- - 락 계층 고정: public.trades(id) -> public.characters(id ASC) -> public.character_items(id ASC)
-- - 오퍼 변경 시 양측 확정 플래그 즉시 리셋 및 offer_version 단조 증가
-- - 장착 중(equipped = true) 또는 귀속/창고 아이템 등록 차단(ITEM_EQUIPPED 등)
-- - 모든 SECURITY DEFINER 함수에 SET search_path = public 명시
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1) trades 및 trade_items 동시성·무결성 스키마 멱등 보강
-- ----------------------------------------------------------------------------

alter table public.trades
  alter column room_code set default 'main',
  alter column status set default 'requested';

alter table public.trades
  add column if not exists initiator_character_id uuid references public.characters(id) on delete cascade,
  add column if not exists partner_character_id uuid references public.characters(id) on delete cascade,
  add column if not exists initiator_cur bigint not null default 0,
  add column if not exists partner_cur bigint not null default 0,
  add column if not exists initiator_confirmed boolean not null default false,
  add column if not exists partner_confirmed boolean not null default false,
  add column if not exists offer_version integer not null default 0,
  add column if not exists completed_at timestamptz;

update public.trades
   set initiator_character_id = coalesce(initiator_character_id, a_character_id),
       partner_character_id = coalesce(partner_character_id, b_character_id),
       initiator_cur = greatest(0, coalesce(initiator_cur, a_cur, 0)),
       partner_cur = greatest(0, coalesce(partner_cur, b_cur, 0)),
       initiator_confirmed = coalesce(initiator_confirmed, a_locked, false),
       partner_confirmed = coalesce(partner_confirmed, b_locked, false),
       completed_at = coalesce(completed_at, case when status in ('completed', 'done') then closed_at else null end)
 where initiator_character_id is null
    or partner_character_id is null;

alter table public.trades
  drop constraint if exists trades_status_check;

alter table public.trades
  add constraint trades_status_check
  check (status in ('requested', 'active', 'pending', 'open', 'locked', 'completed', 'done', 'cancelled'));

alter table public.trades
  drop constraint if exists trades_initiator_partner_cur_check;

alter table public.trades
  add constraint trades_initiator_partner_cur_check
  check (initiator_cur >= 0 and partner_cur >= 0 and a_cur >= 0 and b_cur >= 0);

alter table public.trades
  drop constraint if exists trades_offer_version_check;

alter table public.trades
  add constraint trades_offer_version_check
  check (offer_version >= 0);

alter table public.trades
  drop constraint if exists trades_no_self_trade_check;

alter table public.trades
  add constraint trades_no_self_trade_check
  check (
    a_character_id <> b_character_id
    and (
      initiator_character_id is null
      or partner_character_id is null
      or initiator_character_id <> partner_character_id
    )
  );

create unique index if not exists uq_trades_open_initiator
  on public.trades (initiator_character_id)
  where status in ('requested', 'active');

create unique index if not exists uq_trades_open_partner
  on public.trades (partner_character_id)
  where status in ('requested', 'active');

create index if not exists idx_trades_initiator_status
  on public.trades (initiator_character_id, status, updated_at desc);

create index if not exists idx_trades_partner_status
  on public.trades (partner_character_id, status, updated_at desc);

-- trade_items 컬럼·양수 수량·동일 슬롯/원본 행 중복 등록 방지 제약 보강
alter table public.trade_items
  add column if not exists owner_character_id uuid references public.characters(id) on delete cascade,
  add column if not exists character_item_id bigint references public.character_items(id) on delete set null,
  add column if not exists enchant smallint not null default 0,
  add column if not exists bag_slot smallint;

update public.trade_items
   set owner_character_id = coalesce(owner_character_id, from_character_id),
       character_item_id = coalesce(character_item_id, item_row_id),
       enchant = coalesce(enchant, enhance, 0)
 where owner_character_id is null
    or (character_item_id is null and item_row_id is not null);

alter table public.trade_items
  drop constraint if exists trade_items_qty_non_negative_check;

alter table public.trade_items
  drop constraint if exists trade_items_qty_positive_check;

alter table public.trade_items
  add constraint trade_items_qty_positive_check
  check (qty > 0 and qty <= 9999);

alter table public.trade_items
  drop constraint if exists trade_items_enchant_range_check;

alter table public.trade_items
  add constraint trade_items_enchant_range_check
  check (enchant between 0 and 15 and enhance between 0 and 15);

create unique index if not exists uq_trade_items_trade_character_item
  on public.trade_items (trade_id, character_item_id)
  where character_item_id is not null;

create unique index if not exists uq_trade_items_trade_owner_bag_slot
  on public.trade_items (trade_id, owner_character_id, bag_slot)
  where bag_slot is not null;

create index if not exists idx_trade_items_owner_character_id
  on public.trade_items (owner_character_id);

create index if not exists idx_trade_items_character_item_id
  on public.trade_items (character_item_id);

-- RLS 및 직접 접근 차단 유지
revoke all on table public.trades, public.trade_items from public, anon, authenticated;
revoke all on sequence public.trade_items_id_seq from public, anon, authenticated;

alter table public.trades enable row level security;
alter table public.trade_items enable row level security;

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
    'schema_version', '0008_trade_rpcs_and_locking'
  );
end;
$$;

-- ----------------------------------------------------------------------------
-- 3) 서버 권위 1:1 거래 RPC 6종 (SECURITY DEFINER + SET search_path = public)
-- ----------------------------------------------------------------------------

-- 3-1) api_trade_get_state: 특정 거래(참여자 한정) 또는 현재 진행 중 거래 상태 조회
create or replace function public.api_trade_get_state(
  p_session_token text,
  p_trade_id uuid default null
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
  v_trade record;
  v_init_id uuid;
  v_part_id uuid;
  v_init_name text := '';
  v_part_name text := '';
  v_init_items jsonb := '[]'::jsonb;
  v_part_items jsonb := '[]'::jsonb;
begin
  if v_token = '' then
    return jsonb_build_object('ok', false, 'code', 'INVALID_SESSION', 'error', 'Invalid or expired session token');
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
    return jsonb_build_object('ok', false, 'code', 'INVALID_SESSION', 'error', 'Invalid or expired session token');
  end if;

  if p_trade_id is not null then
    select t.*
      into v_trade
      from public.trades t
     where t.id = p_trade_id
     limit 1;

    if not found then
      return jsonb_build_object('ok', false, 'code', 'TRADE_NOT_FOUND', 'error', 'Trade not found');
    end if;

    v_init_id := coalesce(v_trade.initiator_character_id, v_trade.a_character_id);
    v_part_id := coalesce(v_trade.partner_character_id, v_trade.b_character_id);

    if v_caller.id <> v_init_id and v_caller.id <> v_part_id then
      return jsonb_build_object('ok', false, 'code', 'NOT_TRADE_PARTICIPANT', 'error', 'Caller is not a participant of this trade');
    end if;
  else
    select t.*
      into v_trade
      from public.trades t
     where t.status in ('requested', 'active')
       and (
         coalesce(t.initiator_character_id, t.a_character_id) = v_caller.id
         or coalesce(t.partner_character_id, t.b_character_id) = v_caller.id
       )
     order by t.updated_at desc
     limit 1;

    if not found then
      return jsonb_build_object(
        'ok', true,
        'character_id', v_caller.id,
        'trade', null,
        'initiator_items', '[]'::jsonb,
        'partner_items', '[]'::jsonb
      );
    end if;

    v_init_id := coalesce(v_trade.initiator_character_id, v_trade.a_character_id);
    v_part_id := coalesce(v_trade.partner_character_id, v_trade.b_character_id);
  end if;

  select coalesce(c.name, '')
    into v_init_name
    from public.characters c
   where c.id = v_init_id;

  select coalesce(c.name, '')
    into v_part_name
    from public.characters c
   where c.id = v_part_id;

  select coalesce(
           jsonb_agg(
             jsonb_build_object(
               'id', ti.id,
               'character_item_id', coalesce(ti.character_item_id, ti.item_row_id),
               'owner_character_id', coalesce(ti.owner_character_id, ti.from_character_id),
               'item_id', ti.item_id,
               'enchant', coalesce(ti.enchant, ti.enhance, 0),
               'enhance', coalesce(ti.enhance, ti.enchant, 0),
               'qty', ti.qty,
               'equip_slot', ti.equip_slot,
               'bag_slot', ti.bag_slot,
               'durability', ti.durability
             )
             order by ti.id asc
           ),
           '[]'::jsonb
         )
    into v_init_items
    from public.trade_items ti
   where ti.trade_id = v_trade.id
     and coalesce(ti.owner_character_id, ti.from_character_id) = v_init_id;

  select coalesce(
           jsonb_agg(
             jsonb_build_object(
               'id', ti.id,
               'character_item_id', coalesce(ti.character_item_id, ti.item_row_id),
               'owner_character_id', coalesce(ti.owner_character_id, ti.from_character_id),
               'item_id', ti.item_id,
               'enchant', coalesce(ti.enchant, ti.enhance, 0),
               'enhance', coalesce(ti.enhance, ti.enchant, 0),
               'qty', ti.qty,
               'equip_slot', ti.equip_slot,
               'bag_slot', ti.bag_slot,
               'durability', ti.durability
             )
             order by ti.id asc
           ),
           '[]'::jsonb
         )
    into v_part_items
    from public.trade_items ti
   where ti.trade_id = v_trade.id
     and coalesce(ti.owner_character_id, ti.from_character_id) = v_part_id;

  return jsonb_build_object(
    'ok', true,
    'character_id', v_caller.id,
    'trade', jsonb_build_object(
      'id', v_trade.id,
      'room_code', v_trade.room_code,
      'status', v_trade.status,
      'offer_version', v_trade.offer_version,
      'initiator_character_id', v_init_id,
      'initiator_name', v_init_name,
      'partner_character_id', v_part_id,
      'partner_name', v_part_name,
      'initiator_cur', v_trade.initiator_cur,
      'partner_cur', v_trade.partner_cur,
      'initiator_confirmed', v_trade.initiator_confirmed,
      'partner_confirmed', v_trade.partner_confirmed,
      'created_at', v_trade.created_at,
      'updated_at', v_trade.updated_at,
      'completed_at', v_trade.completed_at
    ),
    'initiator_items', v_init_items,
    'partner_items', v_part_items
  );
end;
$$;

-- 3-2) api_trade_request: PK 오름차순 FOR UPDATE 잠금 기반 1:1 거래 요청 생성
create or replace function public.api_trade_request(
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
  v_target record;
  v_locked_count int := 0;
  v_trade_id uuid;
  v_now timestamptz := now();
begin
  if v_token = '' then
    return jsonb_build_object('ok', false, 'code', 'INVALID_SESSION', 'error', 'Invalid or expired session token');
  end if;

  if p_target_character_id is null then
    return jsonb_build_object('ok', false, 'code', 'INVALID_TARGET', 'error', 'Target character id is required');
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

  if p_target_character_id = v_caller.id then
    return jsonb_build_object('ok', false, 'code', 'SELF_TRADE_NOT_ALLOWED', 'error', 'Cannot request a trade with yourself');
  end if;

  -- 두 캐릭터 행을 반드시 PK 오름차순(ORDER BY id ASC FOR UPDATE)으로 잠가 교착 원천 차단
  perform 1
    from public.characters c
   where c.id in (v_caller.id, p_target_character_id)
     and c.deleted_at is null
   order by c.id asc
     for update;

  get diagnostics v_locked_count = row_count;
  if v_locked_count <> 2 then
    return jsonb_build_object('ok', false, 'code', 'TARGET_NOT_FOUND', 'error', 'Target character not found');
  end if;

  select c.id, c.room_code, c.name
    into v_target
    from public.characters c
   where c.id = p_target_character_id
     and c.deleted_at is null;

  if v_target.room_code <> v_caller.room_code then
    return jsonb_build_object('ok', false, 'code', 'TARGET_NOT_FOUND', 'error', 'Target character is not in the same room');
  end if;

  -- 발신자 또는 대상자가 미종료('requested' 또는 'active') 거래에 이미 참여 중이면 차단
  if exists (
    select 1
      from public.trades t
     where t.status in ('requested', 'active')
       and (
         coalesce(t.initiator_character_id, t.a_character_id) in (v_caller.id, v_target.id)
         or coalesce(t.partner_character_id, t.b_character_id) in (v_caller.id, v_target.id)
       )
  ) then
    return jsonb_build_object(
      'ok', false,
      'code', 'CHARACTER_IN_ACTIVE_TRADE',
      'error', 'One of the characters is already participating in an active or requested trade'
    );
  end if;

  insert into public.trades (
    room_code,
    a_character_id,
    b_character_id,
    initiator_character_id,
    partner_character_id,
    a_cur,
    b_cur,
    initiator_cur,
    partner_cur,
    a_locked,
    b_locked,
    initiator_confirmed,
    partner_confirmed,
    offer_version,
    status,
    created_at,
    updated_at
  )
  values (
    v_caller.room_code,
    v_caller.id,
    v_target.id,
    v_caller.id,
    v_target.id,
    0,
    0,
    0,
    0,
    false,
    false,
    false,
    false,
    0,
    'requested',
    v_now,
    v_now
  )
  returning id into v_trade_id;

  insert into public.audit_log (rpc_name, actor_character_id, payload, ok)
  values (
    'api_trade_request',
    v_caller.id,
    jsonb_build_object(
      'trade_id', v_trade_id,
      'initiator_character_id', v_caller.id,
      'partner_character_id', v_target.id
    ),
    true
  );

  return public.api_trade_get_state(v_token, v_trade_id)
    || jsonb_build_object('trade_id', v_trade_id, 'status', 'requested');
end;
$$;

-- 3-3) api_trade_respond: 수신자(partner) 수락('active') 또는 거절('cancelled')
create or replace function public.api_trade_respond(
  p_session_token text,
  p_trade_id uuid,
  p_accept boolean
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
  v_trade public.trades%rowtype;
  v_init_id uuid;
  v_part_id uuid;
  v_locked_count int := 0;
  v_now timestamptz := now();
begin
  if v_token = '' then
    return jsonb_build_object('ok', false, 'code', 'INVALID_SESSION', 'error', 'Invalid or expired session token');
  end if;

  if p_trade_id is null then
    return jsonb_build_object('ok', false, 'code', 'INVALID_TRADE', 'error', 'Trade id is required');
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

  -- 1단계: trades 행 FOR UPDATE 잠금
  select *
    into v_trade
    from public.trades t
   where t.id = p_trade_id
     for update;

  if not found then
    return jsonb_build_object('ok', false, 'code', 'TRADE_NOT_FOUND', 'error', 'Trade not found');
  end if;

  v_init_id := coalesce(v_trade.initiator_character_id, v_trade.a_character_id);
  v_part_id := coalesce(v_trade.partner_character_id, v_trade.b_character_id);

  if v_caller.id <> v_part_id then
    return jsonb_build_object('ok', false, 'code', 'NOT_TRADE_PARTNER', 'error', 'Only the invited trade partner can respond');
  end if;

  if v_trade.status <> 'requested' then
    return jsonb_build_object('ok', false, 'code', 'INVALID_TRADE_STATE', 'status', v_trade.status, 'error', 'Trade is not in requested state');
  end if;

  if coalesce(p_accept, false) = false then
    update public.trades
       set status = 'cancelled',
           closed_at = v_now,
           updated_at = v_now
     where id = p_trade_id;

    insert into public.audit_log (rpc_name, actor_character_id, payload, ok)
    values (
      'api_trade_respond',
      v_caller.id,
      jsonb_build_object('trade_id', p_trade_id, 'accepted', false, 'status', 'cancelled'),
      true
    );

    return jsonb_build_object(
      'ok', true,
      'trade_id', p_trade_id,
      'accepted', false,
      'status', 'cancelled'
    );
  end if;

  -- 2단계: 수락 시 두 캐릭터 행을 PK 오름차순 FOR UPDATE로 잠금 후 다른 활성 거래 재검증
  perform 1
    from public.characters c
   where c.id in (v_init_id, v_part_id)
     and c.deleted_at is null
   order by c.id asc
     for update;

  get diagnostics v_locked_count = row_count;
  if v_locked_count <> 2 then
    update public.trades
       set status = 'cancelled',
           closed_at = v_now,
           updated_at = v_now
     where id = p_trade_id;
    return jsonb_build_object('ok', false, 'code', 'PARTICIPANT_UNAVAILABLE', 'error', 'One of the participants is no longer available');
  end if;

  if exists (
    select 1
      from public.trades t
     where t.id <> p_trade_id
       and t.status in ('requested', 'active')
       and (
         coalesce(t.initiator_character_id, t.a_character_id) in (v_init_id, v_part_id)
         or coalesce(t.partner_character_id, t.b_character_id) in (v_init_id, v_part_id)
       )
  ) then
    return jsonb_build_object(
      'ok', false,
      'code', 'CHARACTER_IN_ACTIVE_TRADE',
      'error', 'Participant is already in another open trade'
    );
  end if;

  update public.trades
     set status = 'active',
         updated_at = v_now
   where id = p_trade_id;

  insert into public.audit_log (rpc_name, actor_character_id, payload, ok)
  values (
    'api_trade_respond',
    v_caller.id,
    jsonb_build_object('trade_id', p_trade_id, 'accepted', true, 'status', 'active'),
    true
  );

  return public.api_trade_get_state(v_token, p_trade_id)
    || jsonb_build_object('trade_id', p_trade_id, 'accepted', true, 'status', 'active');
end;
$$;

-- 3-4) api_trade_set_offer: 오퍼(크로니아·아이템) 설정 + 장착 아이템 차단 + 양측 확정 즉시 리셋
create or replace function public.api_trade_set_offer(
  p_session_token text,
  p_trade_id uuid,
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
  v_trade public.trades%rowtype;
  v_caller_char public.characters%rowtype;
  v_init_id uuid;
  v_part_id uuid;
  v_is_initiator boolean := false;
  v_offer_cur bigint := coalesce(p_cur, 0);
  v_items_arg jsonb := coalesce(p_items, '[]'::jsonb);
  v_elem jsonb;
  v_req_row_id bigint;
  v_req_bag_slot smallint;
  v_req_item_id text;
  v_req_enchant int;
  v_req_qty int;
  v_ci public.character_items%rowtype;
  v_used_row_ids bigint[] := array[]::bigint[];
  v_used_bag_slots smallint[] := array[]::smallint[];
  v_validated_rows jsonb := '[]'::jsonb;
  v_row_entry jsonb;
  v_new_version int;
  v_now timestamptz := now();
begin
  if v_token = '' then
    return jsonb_build_object('ok', false, 'code', 'INVALID_SESSION', 'error', 'Invalid or expired session token');
  end if;

  if p_trade_id is null then
    return jsonb_build_object('ok', false, 'code', 'INVALID_TRADE', 'error', 'Trade id is required');
  end if;

  if v_offer_cur < 0 or v_offer_cur > 999999999 then
    return jsonb_build_object('ok', false, 'code', 'INVALID_AMOUNT', 'error', 'Invalid Cronia amount');
  end if;

  if jsonb_typeof(v_items_arg) <> 'array' or jsonb_array_length(v_items_arg) > 12 then
    return jsonb_build_object('ok', false, 'code', 'INVALID_ITEMS', 'error', 'p_items must be an array of at most 12 items');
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
    return jsonb_build_object('ok', false, 'code', 'INVALID_SESSION', 'error', 'Invalid or expired session token');
  end if;

  -- 락 계층: trades -> characters -> character_items(id ASC)
  select *
    into v_trade
    from public.trades t
   where t.id = p_trade_id
     for update;

  if not found then
    return jsonb_build_object('ok', false, 'code', 'TRADE_NOT_FOUND', 'error', 'Trade not found');
  end if;

  v_init_id := coalesce(v_trade.initiator_character_id, v_trade.a_character_id);
  v_part_id := coalesce(v_trade.partner_character_id, v_trade.b_character_id);

  if v_caller_id = v_init_id then
    v_is_initiator := true;
  elsif v_caller_id = v_part_id then
    v_is_initiator := false;
  else
    return jsonb_build_object('ok', false, 'code', 'NOT_TRADE_PARTICIPANT', 'error', 'Caller is not a participant of this trade');
  end if;

  if v_trade.status <> 'active' then
    return jsonb_build_object('ok', false, 'code', 'TRADE_NOT_ACTIVE', 'status', v_trade.status, 'error', 'Offers can only be modified while trade is active');
  end if;

  select *
    into v_caller_char
    from public.characters c
   where c.id = v_caller_id
     and c.deleted_at is null
     for update;

  if not found then
    return jsonb_build_object('ok', false, 'code', 'INVALID_SESSION', 'error', 'Character not found');
  end if;

  if v_offer_cur > v_caller_char.cur then
    return jsonb_build_object(
      'ok', false,
      'code', 'INSUFFICIENT_CURRENCY',
      'available_cur', v_caller_char.cur,
      'requested_cur', v_offer_cur,
      'error', 'Offered Cronia exceeds current holdings'
    );
  end if;

  -- 호출자 보유 아이템 행 전체 PK 오름차순 FOR UPDATE 잠금
  perform 1
    from public.character_items ci
   where ci.character_id = v_caller_id
   order by ci.id asc
     for update;

  for v_elem in select jsonb_array_elements(v_items_arg)
  loop
    if jsonb_typeof(v_elem) <> 'object' then
      return jsonb_build_object('ok', false, 'code', 'INVALID_ITEMS', 'error', 'Each offered item must be a JSON object');
    end if;

    v_req_row_id := null;
    if v_elem ? 'character_item_id' and jsonb_typeof(v_elem->'character_item_id') in ('number', 'string') then
      v_req_row_id := (v_elem->>'character_item_id')::bigint;
    elsif v_elem ? 'item_row_id' and jsonb_typeof(v_elem->'item_row_id') in ('number', 'string') then
      v_req_row_id := (v_elem->>'item_row_id')::bigint;
    elsif v_elem ? 'id' and jsonb_typeof(v_elem->'id') in ('number', 'string') then
      v_req_row_id := (v_elem->>'id')::bigint;
    end if;

    v_req_bag_slot := null;
    if v_elem ? 'bag_slot' and jsonb_typeof(v_elem->'bag_slot') in ('number', 'string') then
      v_req_bag_slot := (v_elem->>'bag_slot')::smallint;
    end if;

    v_req_item_id := nullif(trim(coalesce(v_elem->>'item_id', '')), '');

    v_req_enchant := null;
    if v_elem ? 'enchant' and jsonb_typeof(v_elem->'enchant') = 'number' then
      v_req_enchant := (v_elem->>'enchant')::int;
    elsif v_elem ? 'enhance' and jsonb_typeof(v_elem->'enhance') = 'number' then
      v_req_enchant := (v_elem->>'enhance')::int;
    end if;

    v_req_qty := coalesce((v_elem->>'qty')::int, 1);
    if v_req_qty <= 0 or v_req_qty > 9999 then
      return jsonb_build_object('ok', false, 'code', 'INVALID_ITEM_QTY', 'error', 'Item qty must be between 1 and 9999');
    end if;

    if v_req_row_id is not null then
      select *
        into v_ci
        from public.character_items ci
       where ci.id = v_req_row_id
         and ci.character_id = v_caller_id;

      if not found then
        return jsonb_build_object('ok', false, 'code', 'ITEM_NOT_OWNED', 'character_item_id', v_req_row_id, 'error', 'Caller does not own this item');
      end if;

      if v_ci.equipped = true then
        return jsonb_build_object('ok', false, 'code', 'ITEM_EQUIPPED', 'character_item_id', v_ci.id, 'item_id', v_ci.item_id, 'error', 'Equipped items cannot be traded');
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
        return jsonb_build_object('ok', false, 'code', 'ITEM_NOT_OWNED', 'bag_slot', v_req_bag_slot, 'error', 'No bag item found in slot');
      end if;
    elsif v_req_item_id is not null then
      -- 미장착 가방 아이템(bag_slot < 100) 중 아직 본 오퍼에 등록되지 않은 행 우선 탐색
      select *
        into v_ci
        from public.character_items ci
       where ci.character_id = v_caller_id
         and ci.equipped = false
         and coalesce(ci.bag_slot, 0) < 100
         and ci.item_id = v_req_item_id
         and (v_req_enchant is null or ci.enhance = v_req_enchant)
         and not (ci.id = any(v_used_row_ids))
       order by ci.bag_slot asc nulls last, ci.id asc
       limit 1;

      if not found then
        -- 만약 장착 중인 동일 아이템을 등록 시도한 경우 ITEM_EQUIPPED로 명확히 차단
        if exists (
          select 1
            from public.character_items eci
           where eci.character_id = v_caller_id
             and eci.equipped = true
             and eci.item_id = v_req_item_id
             and (v_req_enchant is null or eci.enhance = v_req_enchant)
        ) then
          return jsonb_build_object('ok', false, 'code', 'ITEM_EQUIPPED', 'item_id', v_req_item_id, 'error', 'Equipped items cannot be traded');
        end if;

        return jsonb_build_object('ok', false, 'code', 'ITEM_NOT_OWNED', 'item_id', v_req_item_id, 'error', 'Matching unequipped item not found in inventory');
      end if;
    else
      return jsonb_build_object('ok', false, 'code', 'INVALID_ITEMS', 'error', 'Item identifier (character_item_id, bag_slot, or item_id) is required');
    end if;

    if coalesce(v_ci.bag_slot, 0) >= 100 then
      return jsonb_build_object('ok', false, 'code', 'ITEM_IN_WAREHOUSE', 'character_item_id', v_ci.id, 'error', 'Warehouse items must be withdrawn to bag before trading');
    end if;

    if v_ci.bound = true then
      return jsonb_build_object('ok', false, 'code', 'ITEM_BOUND', 'character_item_id', v_ci.id, 'error', 'Bound items cannot be traded');
    end if;

    if v_req_item_id is not null and v_ci.item_id <> v_req_item_id then
      return jsonb_build_object('ok', false, 'code', 'ITEM_MISMATCH', 'error', 'Item id does not match inventory row');
    end if;

    if v_req_enchant is not null and v_ci.enhance <> v_req_enchant then
      return jsonb_build_object('ok', false, 'code', 'ITEM_MISMATCH', 'error', 'Item enchant level does not match inventory row');
    end if;

    if v_ci.qty < v_req_qty then
      return jsonb_build_object(
        'ok', false,
        'code', 'INSUFFICIENT_ITEM_QTY',
        'available_qty', v_ci.qty,
        'requested_qty', v_req_qty,
        'error', 'Insufficient item quantity'
      );
    end if;

    if v_ci.id = any(v_used_row_ids) or (v_ci.bag_slot is not null and v_ci.bag_slot = any(v_used_bag_slots)) then
      return jsonb_build_object('ok', false, 'code', 'DUPLICATE_TRADE_ITEM', 'character_item_id', v_ci.id, 'error', 'Cannot register the same inventory slot twice in one trade');
    end if;

    v_used_row_ids := array_append(v_used_row_ids, v_ci.id);
    if v_ci.bag_slot is not null then
      v_used_bag_slots := array_append(v_used_bag_slots, v_ci.bag_slot);
    end if;

    v_validated_rows := v_validated_rows || jsonb_build_array(
      jsonb_build_object(
        'character_item_id', v_ci.id,
        'item_id', v_ci.item_id,
        'enhance', v_ci.enhance,
        'qty', v_req_qty,
        'equip_slot', v_ci.equip_slot,
        'bag_slot', v_ci.bag_slot,
        'durability', v_ci.durability,
        'bound', v_ci.bound
      )
    );
  end loop;

  -- 호출자의 기존 trade_items 등록분 교체
  delete from public.trade_items
   where trade_id = p_trade_id
     and coalesce(owner_character_id, from_character_id) = v_caller_id;

  for v_row_entry in select jsonb_array_elements(v_validated_rows)
  loop
    insert into public.trade_items (
      trade_id,
      from_character_id,
      owner_character_id,
      item_row_id,
      character_item_id,
      item_id,
      enhance,
      enchant,
      qty,
      cur_amount,
      equip_slot,
      bag_slot,
      durability,
      bound,
      created_at
    )
    values (
      p_trade_id,
      v_caller_id,
      v_caller_id,
      (v_row_entry->>'character_item_id')::bigint,
      (v_row_entry->>'character_item_id')::bigint,
      v_row_entry->>'item_id',
      (v_row_entry->>'enhance')::smallint,
      (v_row_entry->>'enhance')::smallint,
      (v_row_entry->>'qty')::int,
      0,
      nullif(v_row_entry->>'equip_slot', ''),
      case when v_row_entry ? 'bag_slot' and jsonb_typeof(v_row_entry->'bag_slot') <> 'null'
        then (v_row_entry->>'bag_slot')::smallint
        else null
      end,
      (v_row_entry->>'durability')::smallint,
      (v_row_entry->>'bound')::boolean,
      v_now
    );
  end loop;

  -- 사기 거래 방지: 오퍼 변경 시 양측 확정 플래그 즉시 false 리셋 + offer_version + 1
  v_new_version := coalesce(v_trade.offer_version, 0) + 1;

  if v_is_initiator then
    update public.trades
       set initiator_cur = v_offer_cur,
           a_cur = v_offer_cur,
           initiator_confirmed = false,
           partner_confirmed = false,
           a_locked = false,
           b_locked = false,
           offer_version = v_new_version,
           updated_at = v_now
     where id = p_trade_id;
  else
    update public.trades
       set partner_cur = v_offer_cur,
           b_cur = v_offer_cur,
           initiator_confirmed = false,
           partner_confirmed = false,
           a_locked = false,
           b_locked = false,
           offer_version = v_new_version,
           updated_at = v_now
     where id = p_trade_id;
  end if;

  insert into public.audit_log (rpc_name, actor_character_id, payload, ok)
  values (
    'api_trade_set_offer',
    v_caller_id,
    jsonb_build_object(
      'trade_id', p_trade_id,
      'cur', v_offer_cur,
      'item_count', jsonb_array_length(v_validated_rows),
      'offer_version', v_new_version
    ),
    true
  );

  return public.api_trade_get_state(v_token, p_trade_id)
    || jsonb_build_object(
      'trade_id', p_trade_id,
      'offer_version', v_new_version,
      'confirmations_reset', true
    );
end;
$$;

-- 3-5) api_trade_confirm: 거래 행 배타 잠금 직렬화 + 양측 확정 시 단 1회 원자적 자산 정산
create or replace function public.api_trade_confirm(
  p_session_token text,
  p_trade_id uuid,
  p_expected_version integer default null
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
  v_trade public.trades%rowtype;
  v_init_id uuid;
  v_part_id uuid;
  v_is_initiator boolean := false;
  v_new_init_conf boolean;
  v_new_part_conf boolean;
  v_init_char public.characters%rowtype;
  v_part_char public.characters%rowtype;
  v_locked_chars int := 0;
  v_ti record;
  v_src_ci public.character_items%rowtype;
  v_receiver_id uuid;
  v_is_equipment boolean;
  v_next_slot smallint;
  v_existing_stack_id bigint;
  v_new_init_cur bigint;
  v_new_part_cur bigint;
  v_transferred_items jsonb := '[]'::jsonb;
  v_now timestamptz := now();
begin
  if v_token = '' then
    return jsonb_build_object('ok', false, 'code', 'INVALID_SESSION', 'error', 'Invalid or expired session token');
  end if;

  if p_trade_id is null then
    return jsonb_build_object('ok', false, 'code', 'INVALID_TRADE', 'error', 'Trade id is required');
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
    return jsonb_build_object('ok', false, 'code', 'INVALID_SESSION', 'error', 'Invalid or expired session token');
  end if;

  -- [1단계] 거래 행 최우선 배타 잠금(FOR UPDATE)으로 동시 확정 요청 직렬화
  select *
    into v_trade
    from public.trades t
   where t.id = p_trade_id
     for update;

  if not found then
    return jsonb_build_object('ok', false, 'code', 'TRADE_NOT_FOUND', 'error', 'Trade not found');
  end if;

  v_init_id := coalesce(v_trade.initiator_character_id, v_trade.a_character_id);
  v_part_id := coalesce(v_trade.partner_character_id, v_trade.b_character_id);

  if v_caller_id = v_init_id then
    v_is_initiator := true;
  elsif v_caller_id = v_part_id then
    v_is_initiator := false;
  else
    return jsonb_build_object('ok', false, 'code', 'NOT_TRADE_PARTICIPANT', 'error', 'Caller is not a participant of this trade');
  end if;

  -- 이미 정산 완료된 경우 중복 지급 없이 멱등 반환
  if v_trade.status in ('completed', 'done') then
    return jsonb_build_object(
      'ok', true,
      'trade_id', p_trade_id,
      'status', 'completed',
      'settled', false,
      'already_completed', true,
      'offer_version', v_trade.offer_version
    );
  end if;

  if v_trade.status = 'cancelled' then
    return jsonb_build_object('ok', false, 'code', 'TRADE_CANCELLED', 'status', 'cancelled', 'error', 'Trade has been cancelled');
  end if;

  if v_trade.status <> 'active' then
    return jsonb_build_object('ok', false, 'code', 'TRADE_NOT_ACTIVE', 'status', v_trade.status, 'error', 'Trade is not active');
  end if;

  if p_expected_version is not null and p_expected_version <> v_trade.offer_version then
    return jsonb_build_object(
      'ok', false,
      'code', 'OFFER_VERSION_MISMATCH',
      'expected_version', p_expected_version,
      'current_version', v_trade.offer_version,
      'error', 'Trade offer changed since confirmation was requested'
    );
  end if;

  v_new_init_conf := case when v_is_initiator then true else coalesce(v_trade.initiator_confirmed, false) end;
  v_new_part_conf := case when not v_is_initiator then true else coalesce(v_trade.partner_confirmed, false) end;

  -- 상대방 미확정 시 호출자 확정 플래그만 저장하고 대기 반환
  if not (v_new_init_conf and v_new_part_conf) then
    update public.trades
       set initiator_confirmed = v_new_init_conf,
           partner_confirmed = v_new_part_conf,
           a_locked = v_new_init_conf,
           b_locked = v_new_part_conf,
           updated_at = v_now
     where id = p_trade_id;

    return jsonb_build_object(
      'ok', true,
      'trade_id', p_trade_id,
      'status', 'waiting_partner',
      'settled', false,
      'initiator_confirmed', v_new_init_conf,
      'partner_confirmed', v_new_part_conf,
      'offer_version', v_trade.offer_version
    );
  end if;

  -- [2단계] 양측 모두 true가 된 유일한 트랜잭션에서 원자적 정산 수행
  -- 2-1) 두 참여자 characters 행 PK 오름차순 FOR UPDATE 잠금
  perform 1
    from public.characters c
   where c.id in (v_init_id, v_part_id)
     and c.deleted_at is null
   order by c.id asc
     for update;

  get diagnostics v_locked_chars = row_count;
  if v_locked_chars <> 2 then
    return jsonb_build_object('ok', false, 'code', 'PARTICIPANT_UNAVAILABLE', 'error', 'Participant unavailable at settlement');
  end if;

  select * into v_init_char from public.characters where id = v_init_id;
  select * into v_part_char from public.characters where id = v_part_id;

  -- 2-2) 양측 character_items 행 전체 PK 오름차순 FOR UPDATE 잠금
  perform 1
    from public.character_items ci
   where ci.character_id in (v_init_id, v_part_id)
   order by ci.id asc
     for update;

  -- 2-3) 정산 시점 보유 크로니아 최종 재검증
  if v_init_char.cur < v_trade.initiator_cur or v_part_char.cur < v_trade.partner_cur then
    update public.trades
       set initiator_confirmed = false,
           partner_confirmed = false,
           a_locked = false,
           b_locked = false,
           offer_version = offer_version + 1,
           updated_at = v_now
     where id = p_trade_id;

    return jsonb_build_object(
      'ok', false,
      'code', 'INSUFFICIENT_CURRENCY',
      'error', 'Participant lacks sufficient Cronia at settlement; confirmations reset'
    );
  end if;

  -- 2-4) 정산 시점 등록 아이템 보유·미장착·수량·강화 수치 최종 재검증
  for v_ti in
    select
      ti.id,
      coalesce(ti.owner_character_id, ti.from_character_id) as owner_id,
      coalesce(ti.character_item_id, ti.item_row_id) as src_item_id,
      ti.item_id,
      coalesce(ti.enchant, ti.enhance, 0)::smallint as enchant_lv,
      ti.qty,
      ti.equip_slot
    from public.trade_items ti
    where ti.trade_id = p_trade_id
    order by ti.id asc
      for update
  loop
    select *
      into v_src_ci
      from public.character_items ci
     where ci.id = v_ti.src_item_id
       and ci.character_id = v_ti.owner_id;

    if not found
       or v_src_ci.equipped = true
       or coalesce(v_src_ci.bag_slot, 0) >= 100
       or v_src_ci.bound = true
       or v_src_ci.item_id <> v_ti.item_id
       or v_src_ci.enhance <> v_ti.enchant_lv
       or v_src_ci.qty < v_ti.qty then
      update public.trades
         set initiator_confirmed = false,
             partner_confirmed = false,
             a_locked = false,
             b_locked = false,
             offer_version = offer_version + 1,
             updated_at = v_now
       where id = p_trade_id;

      return jsonb_build_object(
        'ok', false,
        'code', case when found and v_src_ci.equipped then 'ITEM_EQUIPPED' else 'ITEM_STATE_CHANGED' end,
        'item_id', v_ti.item_id,
        'error', 'Offered item state changed before settlement; confirmations reset'
      );
    end if;
  end loop;

  -- 2-5) 서브트랜잭션 내 크로니아 및 아이템 원자적 이전 (슬롯 초과 등 예외 발생 시 전액 롤백)
  begin
    v_new_init_cur := v_init_char.cur - v_trade.initiator_cur + v_trade.partner_cur;
    v_new_part_cur := v_part_char.cur - v_trade.partner_cur + v_trade.initiator_cur;

    update public.characters
       set cur = v_new_init_cur,
           updated_at = v_now
     where id = v_init_id;

    update public.characters
       set cur = v_new_part_cur,
           updated_at = v_now
     where id = v_part_id;

    for v_ti in
      select
        ti.id,
        coalesce(ti.owner_character_id, ti.from_character_id) as owner_id,
        coalesce(ti.character_item_id, ti.item_row_id) as src_item_id,
        ti.item_id,
        coalesce(ti.enchant, ti.enhance, 0)::smallint as enchant_lv,
        ti.qty,
        ti.equip_slot
      from public.trade_items ti
      where ti.trade_id = p_trade_id
      order by ti.id asc
    loop
      select *
        into v_src_ci
        from public.character_items ci
       where ci.id = v_ti.src_item_id
         and ci.character_id = v_ti.owner_id;

      v_receiver_id := case when v_ti.owner_id = v_init_id then v_part_id else v_init_id end;
      v_is_equipment := (
        v_src_ci.equip_slot is not null
        or v_src_ci.enhance > 0
        or coalesce(v_src_ci.bag_slot, 0) between 50 and 99
      );

      if v_is_equipment then
        select s::smallint
          into v_next_slot
          from generate_series(50, 99) as s
         where not exists (
                 select 1
                   from public.character_items rci
                  where rci.character_id = v_receiver_id
                    and rci.equipped = false
                    and rci.bag_slot = s::smallint
               )
         order by s asc
         limit 1;

        if v_next_slot is null then
          raise exception 'RECEIVER_BAG_FULL' using errcode = 'P0001';
        end if;

        if v_src_ci.qty = v_ti.qty then
          update public.character_items
             set character_id = v_receiver_id,
                 equipped = false,
                 bag_slot = v_next_slot
           where id = v_src_ci.id;
        else
          update public.character_items
             set qty = v_src_ci.qty - v_ti.qty
           where id = v_src_ci.id;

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
            v_receiver_id,
            v_src_ci.item_id,
            v_src_ci.enhance,
            v_ti.qty,
            v_next_slot,
            v_src_ci.equip_slot,
            false,
            v_src_ci.durability,
            false
          );
        end if;
      else
        -- 중첩 가능한 소모품/재료(bag_slot 0..49)
        if v_src_ci.qty = v_ti.qty then
          delete from public.character_items
           where id = v_src_ci.id;
        else
          update public.character_items
             set qty = v_src_ci.qty - v_ti.qty
           where id = v_src_ci.id;
        end if;

        select rci.id
          into v_existing_stack_id
          from public.character_items rci
         where rci.character_id = v_receiver_id
           and rci.equipped = false
           and rci.equip_slot is null
           and rci.enhance = 0
           and rci.bound = false
           and coalesce(rci.bag_slot, 0) between 0 and 49
           and rci.item_id = v_src_ci.item_id
         order by rci.bag_slot asc nulls last, rci.id asc
         limit 1;

        if v_existing_stack_id is not null then
          update public.character_items
             set qty = qty + v_ti.qty
           where id = v_existing_stack_id;
        else
          select s::smallint
            into v_next_slot
            from generate_series(0, 49) as s
           where not exists (
                   select 1
                     from public.character_items rci
                    where rci.character_id = v_receiver_id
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
            v_receiver_id,
            v_src_ci.item_id,
            0,
            v_ti.qty,
            v_next_slot,
            null,
            false,
            v_src_ci.durability,
            false
          );
        end if;
      end if;

      v_transferred_items := v_transferred_items || jsonb_build_array(
        jsonb_build_object(
          'from_character_id', v_ti.owner_id,
          'to_character_id', v_receiver_id,
          'item_id', v_ti.item_id,
          'enchant', v_ti.enchant_lv,
          'qty', v_ti.qty
        )
      );
    end loop;

    update public.trades
       set initiator_confirmed = true,
           partner_confirmed = true,
           a_locked = true,
           b_locked = true,
           status = 'completed',
           completed_at = v_now,
           closed_at = v_now,
           updated_at = v_now
     where id = p_trade_id;

    insert into public.audit_log (rpc_name, actor_character_id, payload, ok)
    values (
      'api_trade_confirm',
      v_caller_id,
      jsonb_build_object(
        'trade_id', p_trade_id,
        'initiator_character_id', v_init_id,
        'partner_character_id', v_part_id,
        'initiator_cur', v_trade.initiator_cur,
        'partner_cur', v_trade.partner_cur,
        'initiator_cur_before', v_init_char.cur,
        'initiator_cur_after', v_new_init_cur,
        'partner_cur_before', v_part_char.cur,
        'partner_cur_after', v_new_part_cur,
        'offer_version', v_trade.offer_version,
        'transferred_items', v_transferred_items
      ),
      true
    );
  exception
    when sqlstate 'P0001' then
      update public.trades
         set initiator_confirmed = false,
             partner_confirmed = false,
             a_locked = false,
             b_locked = false,
             updated_at = v_now
       where id = p_trade_id;

      return jsonb_build_object(
        'ok', false,
        'code', 'RECEIVER_BAG_FULL',
        'error', 'Receiver inventory does not have enough free slots'
      );
  end;

  return jsonb_build_object(
    'ok', true,
    'trade_id', p_trade_id,
    'status', 'completed',
    'settled', true,
    'offer_version', v_trade.offer_version,
    'initiator_cur_after', v_new_init_cur,
    'partner_cur_after', v_new_part_cur,
    'transferred_items', v_transferred_items
  );
end;
$$;

-- 3-6) api_trade_cancel: 미완료 거래 취소 (이미 completed이면 TRADE_ALREADY_COMPLETED 거부)
create or replace function public.api_trade_cancel(
  p_session_token text,
  p_trade_id uuid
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
  v_trade public.trades%rowtype;
  v_init_id uuid;
  v_part_id uuid;
  v_now timestamptz := now();
begin
  if v_token = '' then
    return jsonb_build_object('ok', false, 'code', 'INVALID_SESSION', 'error', 'Invalid or expired session token');
  end if;

  if p_trade_id is null then
    return jsonb_build_object('ok', false, 'code', 'INVALID_TRADE', 'error', 'Trade id is required');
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
    return jsonb_build_object('ok', false, 'code', 'INVALID_SESSION', 'error', 'Invalid or expired session token');
  end if;

  select *
    into v_trade
    from public.trades t
   where t.id = p_trade_id
     for update;

  if not found then
    return jsonb_build_object('ok', false, 'code', 'TRADE_NOT_FOUND', 'error', 'Trade not found');
  end if;

  v_init_id := coalesce(v_trade.initiator_character_id, v_trade.a_character_id);
  v_part_id := coalesce(v_trade.partner_character_id, v_trade.b_character_id);

  if v_caller_id <> v_init_id and v_caller_id <> v_part_id then
    return jsonb_build_object('ok', false, 'code', 'NOT_TRADE_PARTICIPANT', 'error', 'Caller is not a participant of this trade');
  end if;

  if v_trade.status in ('completed', 'done') then
    return jsonb_build_object('ok', false, 'code', 'TRADE_ALREADY_COMPLETED', 'status', 'completed', 'error', 'Completed trade cannot be cancelled');
  end if;

  if v_trade.status = 'cancelled' then
    return jsonb_build_object('ok', true, 'trade_id', p_trade_id, 'status', 'cancelled', 'already_cancelled', true);
  end if;

  update public.trades
     set status = 'cancelled',
         initiator_confirmed = false,
         partner_confirmed = false,
         a_locked = false,
         b_locked = false,
         closed_at = v_now,
         updated_at = v_now
   where id = p_trade_id;

  insert into public.audit_log (rpc_name, actor_character_id, payload, ok)
  values (
    'api_trade_cancel',
    v_caller_id,
    jsonb_build_object('trade_id', p_trade_id, 'previous_status', v_trade.status),
    true
  );

  return jsonb_build_object(
    'ok', true,
    'trade_id', p_trade_id,
    'status', 'cancelled'
  );
end;
$$;

-- ----------------------------------------------------------------------------
-- 4) RPC 실행 권한 설정: PUBLIC 회수 후 anon 및 authenticated 부여
-- ----------------------------------------------------------------------------
revoke all on function public.api_health() from public;
revoke all on function public.api_trade_get_state(text, uuid) from public;
revoke all on function public.api_trade_request(text, uuid) from public;
revoke all on function public.api_trade_respond(text, uuid, boolean) from public;
revoke all on function public.api_trade_set_offer(text, uuid, bigint, jsonb) from public;
revoke all on function public.api_trade_confirm(text, uuid, integer) from public;
revoke all on function public.api_trade_cancel(text, uuid) from public;

grant execute on function public.api_health() to anon, authenticated;
grant execute on function public.api_trade_get_state(text, uuid) to anon, authenticated;
grant execute on function public.api_trade_request(text, uuid) to anon, authenticated;
grant execute on function public.api_trade_respond(text, uuid, boolean) to anon, authenticated;
grant execute on function public.api_trade_set_offer(text, uuid, bigint, jsonb) to anon, authenticated;
grant execute on function public.api_trade_confirm(text, uuid, integer) to anon, authenticated;
grant execute on function public.api_trade_cancel(text, uuid) to anon, authenticated;
