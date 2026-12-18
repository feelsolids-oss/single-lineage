-- ============================================================================
-- 0009_mail_rpcs.sql
-- 발트라 연대기 Stage 4 (P4-3): 발송 에스크로 및 단일 수령 행 잠금(FOR UPDATE) 기반 우편 RPC 5종
-- - 락 계층 고정: public.mails(id) -> public.characters(id) -> public.character_items(id ASC)
-- - 발송 시점 즉시 에스크로 차감(크로니아·아이템·강화 수치 enhance 보존)
-- - 수령 시점 FOR UPDATE 직렬화 + claimed_at 단일 지급 보장 + 미수령 첨부 우편 삭제 차단
-- - 모든 SECURITY DEFINER 함수에 SET search_path = public 명시
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1) mails 및 mail_items 스키마·제약조건·인덱스 멱등 보강
-- ----------------------------------------------------------------------------

alter table public.mails
  alter column room_code set default 'main',
  alter column subject set default '',
  alter column status set default 'unread';

alter table public.mails
  add column if not exists sender_character_id uuid references public.characters(id) on delete set null,
  add column if not exists recipient_character_id uuid references public.characters(id) on delete cascade,
  add column if not exists sender_name text not null default '',
  add column if not exists recipient_name text not null default '',
  add column if not exists title text not null default '',
  add column if not exists attached_cur bigint not null default 0,
  add column if not exists is_read boolean not null default false,
  add column if not exists read_at timestamptz,
  add column if not exists deleted_at timestamptz;

update public.mails
   set sender_character_id = coalesce(sender_character_id, from_character_id),
       recipient_character_id = coalesce(recipient_character_id, to_character_id),
       title = case when coalesce(title, '') = '' then coalesce(subject, '') else title end,
       attached_cur = greatest(0, coalesce(attached_cur, cur_amount, 0))
 where sender_character_id is null
    or recipient_character_id is null
    or coalesce(title, '') = '';

alter table public.mails
  drop constraint if exists mails_cur_amount_check;

alter table public.mails
  drop constraint if exists mails_attached_cur_non_negative_check;

alter table public.mails
  add constraint mails_attached_cur_non_negative_check
  check (cur_amount >= 0 and attached_cur >= 0);

alter table public.mails
  drop constraint if exists mails_status_check;

alter table public.mails
  add constraint mails_status_check
  check (status in ('unread', 'read', 'claimed', 'deleted', 'pending', 'locked', 'completed', 'cancelled'));

alter table public.mails
  drop constraint if exists mails_no_self_mail_check;

alter table public.mails
  add constraint mails_no_self_mail_check
  check (
    (from_character_id is null or from_character_id <> to_character_id)
    and (
      sender_character_id is null
      or recipient_character_id is null
      or sender_character_id <> recipient_character_id
    )
  );

create index if not exists idx_mails_recipient_inbox
  on public.mails (recipient_character_id, created_at desc)
  where deleted_at is null;

create index if not exists idx_mails_sender_sent
  on public.mails (sender_character_id, created_at desc);

create index if not exists idx_mails_from_character_id
  on public.mails (from_character_id);

-- mail_items: item_id 필수화, 양수 수량(qty > 0), 강화 수치(enhance 0..15) 및 메타데이터(meta) 보강
update public.mail_items
   set item_id = 'red_potion'
 where item_id is null;

alter table public.mail_items
  alter column item_id set not null;

alter table public.mail_items
  add column if not exists meta jsonb not null default '{}'::jsonb;

alter table public.mail_items
  drop constraint if exists mail_items_item_id_nonempty_check;

alter table public.mail_items
  add constraint mail_items_item_id_nonempty_check
  check (char_length(trim(item_id)) between 1 and 64);

alter table public.mail_items
  drop constraint if exists mail_items_qty_non_negative_check;

alter table public.mail_items
  drop constraint if exists mail_items_qty_positive_check;

alter table public.mail_items
  add constraint mail_items_qty_positive_check
  check (qty > 0 and qty <= 9999);

alter table public.mail_items
  drop constraint if exists mail_items_enhance_check;

alter table public.mail_items
  add constraint mail_items_enhance_check
  check (enhance between 0 and 15);

create index if not exists idx_mail_items_item_row_id
  on public.mail_items (item_row_id);

-- RLS 활성화 및 클라이언트 직접 접근 원천 차단 유지
revoke all on table public.mails, public.mail_items from public, anon, authenticated;
revoke all on sequence public.mail_items_id_seq from public, anon, authenticated;

alter table public.mails enable row level security;
alter table public.mail_items enable row level security;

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
    'schema_version', '0009_mail_rpcs'
  );
end;
$$;

-- ----------------------------------------------------------------------------
-- 3) 서버 권위 우편 RPC 5종 (SECURITY DEFINER + SET search_path = public)
-- ----------------------------------------------------------------------------

-- 3-1) api_mail_send: 발송자 보유 검증 + 즉시 에스크로 차감 + 우편·첨부 원자 생성
create or replace function public.api_mail_send(
  p_session_token text,
  p_recipient_character_id uuid default null,
  p_recipient_name text default null,
  p_title text default '',
  p_body text default '',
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
  v_sender record;
  v_sender_char public.characters%rowtype;
  v_recipient record;
  v_clean_recip_name text := nullif(trim(coalesce(p_recipient_name, '')), '');
  v_clean_title text := trim(coalesce(p_title, ''));
  v_clean_body text := coalesce(p_body, '');
  v_attach_cur bigint := coalesce(p_cur, 0);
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
  v_escrow_items jsonb := '[]'::jsonb;
  v_entry jsonb;
  v_mail_id uuid;
  v_new_sender_cur bigint;
  v_now timestamptz := now();
begin
  if v_token = '' then
    return jsonb_build_object('ok', false, 'code', 'INVALID_SESSION', 'error', 'INVALID_SESSION');
  end if;

  if char_length(v_clean_title) < 1 or char_length(v_clean_title) > 80 then
    return jsonb_build_object('ok', false, 'code', 'INVALID_TITLE', 'error', 'INVALID_TITLE');
  end if;

  if char_length(v_clean_body) > 500 then
    return jsonb_build_object('ok', false, 'code', 'INVALID_BODY', 'error', 'INVALID_BODY');
  end if;

  if v_attach_cur < 0 or v_attach_cur > 999999999 then
    return jsonb_build_object('ok', false, 'code', 'INVALID_AMOUNT', 'error', 'INVALID_AMOUNT');
  end if;

  if jsonb_typeof(v_items_arg) <> 'array' then
    return jsonb_build_object('ok', false, 'code', 'INVALID_ITEMS', 'error', 'INVALID_ITEMS');
  end if;

  if jsonb_array_length(v_items_arg) > 5 then
    return jsonb_build_object('ok', false, 'code', 'TOO_MANY_ATTACHMENTS', 'error', 'TOO_MANY_ATTACHMENTS');
  end if;

  v_token_hash := encode(extensions.digest(convert_to(v_token, 'UTF8'), 'sha256'), 'hex');

  select c.id, c.room_code, c.name
    into v_sender
    from public.sessions s
    join public.characters c on c.id = s.character_id
   where s.token_hash = v_token_hash
     and s.expires_at > v_now
     and c.deleted_at is null
   limit 1;

  if not found then
    return jsonb_build_object('ok', false, 'code', 'INVALID_SESSION', 'error', 'INVALID_SESSION');
  end if;

  -- 수신자 조회 (ID 우선, 없으면 공백 제거한 닉네임 정확히 일치)
  if p_recipient_character_id is not null then
    if p_recipient_character_id = v_sender.id then
      return jsonb_build_object('ok', false, 'code', 'SELF_MAIL_NOT_ALLOWED', 'error', 'SELF_MAIL_NOT_ALLOWED');
    end if;

    select c.id, c.room_code, c.name
      into v_recipient
      from public.characters c
     where c.id = p_recipient_character_id
       and c.room_code = v_sender.room_code
       and c.deleted_at is null
     limit 1;
  elsif v_clean_recip_name is not null then
    if v_clean_recip_name = v_sender.name then
      return jsonb_build_object('ok', false, 'code', 'SELF_MAIL_NOT_ALLOWED', 'error', 'SELF_MAIL_NOT_ALLOWED');
    end if;

    select c.id, c.room_code, c.name
      into v_recipient
      from public.characters c
     where c.room_code = v_sender.room_code
       and c.name = v_clean_recip_name
       and c.deleted_at is null
     limit 1;
  else
    return jsonb_build_object('ok', false, 'code', 'RECIPIENT_NOT_FOUND', 'error', 'RECIPIENT_NOT_FOUND');
  end if;

  if v_recipient.id is null then
    return jsonb_build_object('ok', false, 'code', 'RECIPIENT_NOT_FOUND', 'error', 'RECIPIENT_NOT_FOUND');
  end if;

  if v_recipient.id = v_sender.id then
    return jsonb_build_object('ok', false, 'code', 'SELF_MAIL_NOT_ALLOWED', 'error', 'SELF_MAIL_NOT_ALLOWED');
  end if;

  -- 발신자 캐릭터 및 인벤토리 행 배타 잠금(FOR UPDATE)
  select *
    into v_sender_char
    from public.characters c
   where c.id = v_sender.id
     and c.deleted_at is null
     for update;

  if not found then
    return jsonb_build_object('ok', false, 'code', 'INVALID_SESSION', 'error', 'INVALID_SESSION');
  end if;

  if v_sender_char.cur < v_attach_cur then
    return jsonb_build_object(
      'ok', false,
      'code', 'INSUFFICIENT_CURRENCY',
      'error', 'INSUFFICIENT_CURRENCY',
      'available_cur', v_sender_char.cur,
      'requested_cur', v_attach_cur
    );
  end if;

  perform 1
    from public.character_items ci
   where ci.character_id = v_sender.id
   order by ci.id asc
     for update;

  -- 첨부 아이템 전수 검증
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
    elsif v_elem ? 'id' and jsonb_typeof(v_elem->'id') in ('number', 'string') then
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
         and ci.character_id = v_sender.id;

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
       where ci.character_id = v_sender.id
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
       where ci.character_id = v_sender.id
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
           where eci.character_id = v_sender.id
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
      return jsonb_build_object('ok', false, 'code', 'DUPLICATE_ATTACHMENT', 'error', 'DUPLICATE_ATTACHMENT');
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

    v_escrow_items := v_escrow_items || jsonb_build_array(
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

  -- [즉시 에스크로 차감] 발송 트랜잭션 안에서 발신자 크로니아 및 인벤토리 아이템 즉시 차감/제거
  v_new_sender_cur := v_sender_char.cur - v_attach_cur;
  if v_attach_cur > 0 then
    update public.characters
       set cur = v_new_sender_cur,
           updated_at = v_now
     where id = v_sender.id;
  end if;

  for v_entry in select jsonb_array_elements(v_escrow_items)
  loop
    if (v_entry->>'src_qty')::int = (v_entry->>'qty')::int then
      delete from public.character_items
       where id = (v_entry->>'src_row_id')::bigint
         and character_id = v_sender.id;
    else
      update public.character_items
         set qty = qty - (v_entry->>'qty')::int
       where id = (v_entry->>'src_row_id')::bigint
         and character_id = v_sender.id;
    end if;
  end loop;

  -- 우편 본문 및 첨부 에스크로 레코드 생성
  insert into public.mails (
    room_code,
    from_character_id,
    to_character_id,
    sender_character_id,
    recipient_character_id,
    sender_name,
    recipient_name,
    subject,
    title,
    body,
    cur_amount,
    attached_cur,
    is_read,
    read_at,
    claimed_at,
    deleted_at,
    status,
    created_at,
    updated_at
  )
  values (
    v_sender.room_code,
    v_sender.id,
    v_recipient.id,
    v_sender.id,
    v_recipient.id,
    v_sender.name,
    v_recipient.name,
    v_clean_title,
    v_clean_title,
    v_clean_body,
    v_attach_cur,
    v_attach_cur,
    false,
    null,
    null,
    null,
    'unread',
    v_now,
    v_now
  )
  returning id into v_mail_id;

  for v_entry in select jsonb_array_elements(v_escrow_items)
  loop
    insert into public.mail_items (
      mail_id,
      item_row_id,
      item_id,
      enhance,
      qty,
      equip_slot,
      durability,
      bound,
      meta,
      created_at
    )
    values (
      v_mail_id,
      null,
      v_entry->>'item_id',
      (v_entry->>'enhance')::smallint,
      (v_entry->>'qty')::int,
      nullif(v_entry->>'equip_slot', ''),
      (v_entry->>'durability')::smallint,
      false,
      jsonb_build_object(
        'is_equipment', (v_entry->>'is_equipment')::boolean,
        'equip_slot', nullif(v_entry->>'equip_slot', ''),
        'durability', (v_entry->>'durability')::int
      ),
      v_now
    );
  end loop;

  insert into public.audit_log (rpc_name, actor_character_id, payload, ok)
  values (
    'api_mail_send',
    v_sender.id,
    jsonb_build_object(
      'mail_id', v_mail_id,
      'sender_character_id', v_sender.id,
      'recipient_character_id', v_recipient.id,
      'attached_cur', v_attach_cur,
      'sender_cur_before', v_sender_char.cur,
      'sender_cur_after', v_new_sender_cur,
      'item_count', jsonb_array_length(v_escrow_items)
    ),
    true
  );

  return jsonb_build_object(
    'ok', true,
    'mail_id', v_mail_id,
    'sender_cur_after', v_new_sender_cur,
    'mail', jsonb_build_object(
      'id', v_mail_id,
      'sender_character_id', v_sender.id,
      'sender_name', v_sender.name,
      'recipient_character_id', v_recipient.id,
      'recipient_name', v_recipient.name,
      'title', v_clean_title,
      'body', v_clean_body,
      'attached_cur', v_attach_cur,
      'is_read', false,
      'claimed_at', null,
      'status', 'unread',
      'has_attachments', (v_attach_cur > 0 or jsonb_array_length(v_escrow_items) > 0),
      'can_claim', (v_attach_cur > 0 or jsonb_array_length(v_escrow_items) > 0),
      'items', (
        select coalesce(
                 jsonb_agg(
                   jsonb_build_object(
                     'item_id', e->>'item_id',
                     'qty', (e->>'qty')::int,
                     'enhance', (e->>'enhance')::int,
                     'equip_slot', nullif(e->>'equip_slot', '')
                   )
                 ),
                 '[]'::jsonb
               )
          from jsonb_array_elements(v_escrow_items) as e
      ),
      'created_at', v_now
    )
  );
end;
$$;

-- 3-2) api_mail_list: 수신함(inbox) / 발신함(sent) 목록 조회
create or replace function public.api_mail_list(
  p_session_token text,
  p_box text default 'inbox',
  p_limit integer default 50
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
  v_box text := lower(trim(coalesce(p_box, 'inbox')));
  v_lim int := least(greatest(coalesce(p_limit, 50), 1), 100);
  v_mails jsonb := '[]'::jsonb;
begin
  if v_token = '' then
    return jsonb_build_object('ok', false, 'code', 'INVALID_SESSION', 'error', 'INVALID_SESSION');
  end if;

  if v_box not in ('inbox', 'sent') then
    return jsonb_build_object('ok', false, 'code', 'INVALID_BOX', 'error', 'INVALID_BOX');
  end if;

  v_token_hash := encode(extensions.digest(convert_to(v_token, 'UTF8'), 'sha256'), 'hex');

  select c.id, c.room_code, c.name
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

  select coalesce(
           jsonb_agg(row_json order by row_created_at desc, row_id desc),
           '[]'::jsonb
         )
    into v_mails
    from (
      select
        m.id as row_id,
        m.created_at as row_created_at,
        jsonb_build_object(
          'id', m.id,
          'mail_id', m.id,
          'sender_character_id', coalesce(m.sender_character_id, m.from_character_id),
          'sender_name', coalesce(nullif(m.sender_name, ''), sc.name, ''),
          'recipient_character_id', coalesce(m.recipient_character_id, m.to_character_id),
          'recipient_name', coalesce(nullif(m.recipient_name, ''), rc.name, ''),
          'title', coalesce(nullif(m.title, ''), m.subject, ''),
          'body', m.body,
          'attached_cur', greatest(0, coalesce(m.attached_cur, m.cur_amount, 0)),
          'cur', greatest(0, coalesce(m.attached_cur, m.cur_amount, 0)),
          'items', coalesce(mi_agg.items_json, '[]'::jsonb),
          'is_read', m.is_read,
          'read_at', m.read_at,
          'claimed_at', m.claimed_at,
          'status', m.status,
          'has_attachments', (
            greatest(0, coalesce(m.attached_cur, m.cur_amount, 0)) > 0
            or coalesce(mi_agg.item_count, 0) > 0
          ),
          'can_claim', (
            (
              greatest(0, coalesce(m.attached_cur, m.cur_amount, 0)) > 0
              or coalesce(mi_agg.item_count, 0) > 0
            )
            and m.claimed_at is null
            and m.deleted_at is null
            and coalesce(m.recipient_character_id, m.to_character_id) = v_caller.id
          ),
          'created_at', m.created_at
        ) as row_json
      from public.mails m
      left join public.characters sc on sc.id = coalesce(m.sender_character_id, m.from_character_id)
      left join public.characters rc on rc.id = coalesce(m.recipient_character_id, m.to_character_id)
      left join lateral (
        select
          count(*)::int as item_count,
          coalesce(
            jsonb_agg(
              jsonb_build_object(
                'id', mi.id,
                'item_id', mi.item_id,
                'qty', mi.qty,
                'enhance', mi.enhance,
                'enchant', mi.enhance,
                'equip_slot', mi.equip_slot,
                'durability', mi.durability
              )
              order by mi.id asc
            ),
            '[]'::jsonb
          ) as items_json
        from public.mail_items mi
        where mi.mail_id = m.id
      ) mi_agg on true
      where (
        (
          v_box = 'inbox'
          and coalesce(m.recipient_character_id, m.to_character_id) = v_caller.id
          and m.deleted_at is null
          and m.status <> 'deleted'
        )
        or (
          v_box = 'sent'
          and coalesce(m.sender_character_id, m.from_character_id) = v_caller.id
        )
      )
      order by m.created_at desc, m.id desc
      limit v_lim
    ) sub;

  return jsonb_build_object(
    'ok', true,
    'box', v_box,
    'mails', v_mails
  );
end;
$$;

-- 3-3) api_mail_read: 발신자·수신자 전용 열람 및 수신자 읽음 상태 갱신
create or replace function public.api_mail_read(
  p_session_token text,
  p_mail_id uuid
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
  v_mail public.mails%rowtype;
  v_sender_id uuid;
  v_recip_id uuid;
  v_sender_name text;
  v_recip_name text;
  v_items_json jsonb := '[]'::jsonb;
  v_item_count int := 0;
  v_att_cur bigint := 0;
  v_has_att boolean := false;
  v_now timestamptz := now();
begin
  if v_token = '' then
    return jsonb_build_object('ok', false, 'code', 'INVALID_SESSION', 'error', 'INVALID_SESSION');
  end if;

  if p_mail_id is null then
    return jsonb_build_object('ok', false, 'code', 'INVALID_MAIL', 'error', 'INVALID_MAIL');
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

  select *
    into v_mail
    from public.mails m
   where m.id = p_mail_id
     for update;

  if not found then
    return jsonb_build_object('ok', false, 'code', 'MAIL_NOT_FOUND', 'error', 'MAIL_NOT_FOUND');
  end if;

  v_sender_id := coalesce(v_mail.sender_character_id, v_mail.from_character_id);
  v_recip_id := coalesce(v_mail.recipient_character_id, v_mail.to_character_id);

  if v_caller.id is distinct from v_sender_id and v_caller.id is distinct from v_recip_id then
    return jsonb_build_object('ok', false, 'code', 'FORBIDDEN', 'error', 'FORBIDDEN');
  end if;

  if v_caller.id = v_recip_id and (v_mail.deleted_at is not null or v_mail.status = 'deleted') then
    return jsonb_build_object('ok', false, 'code', 'MAIL_DELETED', 'error', 'MAIL_DELETED');
  end if;

  if v_caller.id = v_recip_id and (v_mail.is_read = false or v_mail.read_at is null) then
    update public.mails
       set is_read = true,
           read_at = coalesce(read_at, v_now),
           status = case when status in ('unread', 'pending') then 'read' else status end,
           updated_at = v_now
     where id = p_mail_id
     returning * into v_mail;
  end if;

  select coalesce(nullif(v_mail.sender_name, ''), c.name, '')
    into v_sender_name
    from public.characters c
   where c.id = v_sender_id;
  v_sender_name := coalesce(v_sender_name, v_mail.sender_name, '');

  select coalesce(nullif(v_mail.recipient_name, ''), c.name, '')
    into v_recip_name
    from public.characters c
   where c.id = v_recip_id;
  v_recip_name := coalesce(v_recip_name, v_mail.recipient_name, '');

  select count(*)::int,
         coalesce(
           jsonb_agg(
             jsonb_build_object(
               'id', mi.id,
               'item_id', mi.item_id,
               'qty', mi.qty,
               'enhance', mi.enhance,
               'enchant', mi.enhance,
               'equip_slot', mi.equip_slot,
               'durability', mi.durability
             )
             order by mi.id asc
           ),
           '[]'::jsonb
         )
    into v_item_count, v_items_json
    from public.mail_items mi
   where mi.mail_id = p_mail_id;

  v_att_cur := greatest(0, coalesce(v_mail.attached_cur, v_mail.cur_amount, 0));
  v_has_att := (v_att_cur > 0 or v_item_count > 0);

  return jsonb_build_object(
    'ok', true,
    'mail', jsonb_build_object(
      'id', v_mail.id,
      'mail_id', v_mail.id,
      'sender_character_id', v_sender_id,
      'sender_name', v_sender_name,
      'recipient_character_id', v_recip_id,
      'recipient_name', v_recip_name,
      'title', coalesce(nullif(v_mail.title, ''), v_mail.subject, ''),
      'body', v_mail.body,
      'attached_cur', v_att_cur,
      'cur', v_att_cur,
      'items', v_items_json,
      'is_read', v_mail.is_read,
      'read_at', v_mail.read_at,
      'claimed_at', v_mail.claimed_at,
      'status', v_mail.status,
      'has_attachments', v_has_att,
      'can_claim', (v_has_att and v_mail.claimed_at is null and v_mail.deleted_at is null and v_caller.id = v_recip_id),
      'created_at', v_mail.created_at
    )
  );
end;
$$;

-- 3-4) api_mail_claim: 우편 행 최우선 배타 잠금(FOR UPDATE) 기반 단일 수령 및 원자적 자산 지급
create or replace function public.api_mail_claim(
  p_session_token text,
  p_mail_id uuid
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
  v_mail public.mails%rowtype;
  v_recip_id uuid;
  v_recip_char public.characters%rowtype;
  v_claim_cur bigint := 0;
  v_item_count int := 0;
  v_mi record;
  v_is_equip boolean;
  v_next_slot smallint;
  v_existing_stack_id bigint;
  v_new_recip_cur bigint;
  v_claimed_items jsonb := '[]'::jsonb;
  v_now timestamptz := now();
begin
  if v_token = '' then
    return jsonb_build_object('ok', false, 'claimed', false, 'code', 'INVALID_SESSION', 'error', 'INVALID_SESSION');
  end if;

  if p_mail_id is null then
    return jsonb_build_object('ok', false, 'claimed', false, 'code', 'INVALID_MAIL', 'error', 'INVALID_MAIL');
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
    return jsonb_build_object('ok', false, 'claimed', false, 'code', 'INVALID_SESSION', 'error', 'INVALID_SESSION');
  end if;

  -- [1단계] 우편 행 최우선 배타 잠금(FOR UPDATE)으로 동시 수령 요청 직렬화
  select *
    into v_mail
    from public.mails m
   where m.id = p_mail_id
     for update;

  if not found then
    return jsonb_build_object('ok', false, 'claimed', false, 'code', 'MAIL_NOT_FOUND', 'error', 'MAIL_NOT_FOUND');
  end if;

  v_recip_id := coalesce(v_mail.recipient_character_id, v_mail.to_character_id);
  if v_caller_id is distinct from v_recip_id then
    return jsonb_build_object(
      'ok', false,
      'claimed', false,
      'code', 'FORBIDDEN_NOT_RECIPIENT',
      'error', 'FORBIDDEN_NOT_RECIPIENT'
    );
  end if;

  if v_mail.deleted_at is not null or v_mail.status = 'deleted' then
    return jsonb_build_object(
      'ok', false,
      'claimed', false,
      'code', 'MAIL_DELETED',
      'error', 'MAIL_DELETED'
    );
  end if;

  -- 중복 수령 원천 차단 (재화·아이템 추가 지급 0건)
  if v_mail.claimed_at is not null then
    return jsonb_build_object(
      'ok', false,
      'claimed', false,
      'already_claimed', true,
      'code', 'MAIL_ALREADY_CLAIMED',
      'error', 'MAIL_ALREADY_CLAIMED'
    );
  end if;

  v_claim_cur := greatest(0, coalesce(v_mail.attached_cur, v_mail.cur_amount, 0));
  select count(*)::int
    into v_item_count
    from public.mail_items mi
   where mi.mail_id = p_mail_id;

  if v_claim_cur = 0 and v_item_count = 0 then
    return jsonb_build_object(
      'ok', false,
      'claimed', false,
      'code', 'NO_ATTACHMENTS',
      'error', 'NO_ATTACHMENTS'
    );
  end if;

  -- [2단계] 수신자 characters 및 character_items 행 FOR UPDATE 잠금 후 원자적 지급
  select *
    into v_recip_char
    from public.characters c
   where c.id = v_recip_id
     and c.deleted_at is null
     for update;

  if not found then
    return jsonb_build_object('ok', false, 'claimed', false, 'code', 'INVALID_SESSION', 'error', 'INVALID_SESSION');
  end if;

  perform 1
    from public.character_items ci
   where ci.character_id = v_recip_id
   order by ci.id asc
     for update;

  begin
    v_new_recip_cur := v_recip_char.cur + v_claim_cur;
    if v_claim_cur > 0 then
      update public.characters
         set cur = v_new_recip_cur,
             updated_at = v_now
       where id = v_recip_id;
    end if;

    for v_mi in
      select
        mi.id,
        mi.item_id,
        mi.qty,
        mi.enhance,
        mi.equip_slot,
        mi.durability,
        mi.meta
      from public.mail_items mi
      where mi.mail_id = p_mail_id
      order by mi.id asc
    loop
      v_is_equip := (
        v_mi.equip_slot is not null
        or v_mi.enhance > 0
        or coalesce((v_mi.meta->>'is_equipment')::boolean, false)
      );

      if v_is_equip then
        select s::smallint
          into v_next_slot
          from generate_series(50, 99) as s
         where not exists (
                 select 1
                   from public.character_items rci
                  where rci.character_id = v_recip_id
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
          v_recip_id,
          v_mi.item_id,
          v_mi.enhance,
          v_mi.qty,
          v_next_slot,
          v_mi.equip_slot,
          false,
          v_mi.durability,
          false
        );
      else
        select rci.id
          into v_existing_stack_id
          from public.character_items rci
         where rci.character_id = v_recip_id
           and rci.equipped = false
           and rci.equip_slot is null
           and rci.enhance = 0
           and rci.bound = false
           and coalesce(rci.bag_slot, 0) between 0 and 49
           and rci.item_id = v_mi.item_id
         order by rci.bag_slot asc nulls last, rci.id asc
         limit 1;

        if v_existing_stack_id is not null then
          update public.character_items
             set qty = qty + v_mi.qty
           where id = v_existing_stack_id;
        else
          select s::smallint
            into v_next_slot
            from generate_series(0, 49) as s
           where not exists (
                   select 1
                     from public.character_items rci
                    where rci.character_id = v_recip_id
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
            v_recip_id,
            v_mi.item_id,
            0,
            v_mi.qty,
            v_next_slot,
            null,
            false,
            v_mi.durability,
            false
          );
        end if;
      end if;

      v_claimed_items := v_claimed_items || jsonb_build_array(
        jsonb_build_object(
          'item_id', v_mi.item_id,
          'qty', v_mi.qty,
          'enhance', v_mi.enhance,
          'enchant', v_mi.enhance,
          'equip_slot', v_mi.equip_slot
        )
      );
    end loop;

    update public.mails
       set claimed_at = v_now,
           is_read = true,
           read_at = coalesce(read_at, v_now),
           status = 'claimed',
           updated_at = v_now
     where id = p_mail_id;

    insert into public.audit_log (rpc_name, actor_character_id, payload, ok)
    values (
      'api_mail_claim',
      v_recip_id,
      jsonb_build_object(
        'mail_id', p_mail_id,
        'claimed_cur', v_claim_cur,
        'recipient_cur_before', v_recip_char.cur,
        'recipient_cur_after', v_new_recip_cur,
        'claimed_items', v_claimed_items
      ),
      true
    );
  exception
    when sqlstate 'P0001' then
      return jsonb_build_object(
        'ok', false,
        'claimed', false,
        'code', 'RECEIVER_BAG_FULL',
        'error', 'RECEIVER_BAG_FULL'
      );
  end;

  return jsonb_build_object(
    'ok', true,
    'mail_id', p_mail_id,
    'claimed', true,
    'already_claimed', false,
    'claimed_cur', v_claim_cur,
    'recipient_cur_after', v_new_recip_cur,
    'claimed_items', v_claimed_items
  );
end;
$$;

-- 3-5) api_mail_delete: 수신자 전용 우편 삭제 (미수령 첨부 존재 시 UNCLAIMED_ATTACHMENTS 거부)
create or replace function public.api_mail_delete(
  p_session_token text,
  p_mail_id uuid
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
  v_mail public.mails%rowtype;
  v_recip_id uuid;
  v_has_attachments boolean := false;
  v_now timestamptz := now();
begin
  if v_token = '' then
    return jsonb_build_object('ok', false, 'code', 'INVALID_SESSION', 'error', 'INVALID_SESSION');
  end if;

  if p_mail_id is null then
    return jsonb_build_object('ok', false, 'code', 'INVALID_MAIL', 'error', 'INVALID_MAIL');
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
    into v_mail
    from public.mails m
   where m.id = p_mail_id
     for update;

  if not found then
    return jsonb_build_object('ok', false, 'code', 'MAIL_NOT_FOUND', 'error', 'MAIL_NOT_FOUND');
  end if;

  v_recip_id := coalesce(v_mail.recipient_character_id, v_mail.to_character_id);
  if v_caller_id is distinct from v_recip_id then
    return jsonb_build_object(
      'ok', false,
      'code', 'FORBIDDEN_NOT_RECIPIENT',
      'error', 'FORBIDDEN_NOT_RECIPIENT'
    );
  end if;

  if v_mail.deleted_at is not null or v_mail.status = 'deleted' then
    return jsonb_build_object(
      'ok', true,
      'mail_id', p_mail_id,
      'deleted', true,
      'already_deleted', true,
      'status', 'deleted'
    );
  end if;

  v_has_attachments := (
    greatest(0, coalesce(v_mail.attached_cur, v_mail.cur_amount, 0)) > 0
    or exists (select 1 from public.mail_items mi where mi.mail_id = p_mail_id)
  );

  if v_has_attachments and v_mail.claimed_at is null then
    return jsonb_build_object(
      'ok', false,
      'code', 'UNCLAIMED_ATTACHMENTS',
      'error', 'UNCLAIMED_ATTACHMENTS'
    );
  end if;

  update public.mails
     set deleted_at = v_now,
         status = 'deleted',
         updated_at = v_now
   where id = p_mail_id;

  insert into public.audit_log (rpc_name, actor_character_id, payload, ok)
  values (
    'api_mail_delete',
    v_recip_id,
    jsonb_build_object('mail_id', p_mail_id, 'had_attachments', v_has_attachments),
    true
  );

  return jsonb_build_object(
    'ok', true,
    'mail_id', p_mail_id,
    'deleted', true,
    'status', 'deleted'
  );
end;
$$;

-- ----------------------------------------------------------------------------
-- 4) RPC 실행 권한 설정: PUBLIC 회수 후 anon 및 authenticated 부여
-- ----------------------------------------------------------------------------
revoke all on function public.api_health() from public;
revoke all on function public.api_mail_send(text, uuid, text, text, text, bigint, jsonb) from public;
revoke all on function public.api_mail_list(text, text, integer) from public;
revoke all on function public.api_mail_read(text, uuid) from public;
revoke all on function public.api_mail_claim(text, uuid) from public;
revoke all on function public.api_mail_delete(text, uuid) from public;

grant execute on function public.api_health() to anon, authenticated;
grant execute on function public.api_mail_send(text, uuid, text, text, text, bigint, jsonb) to anon, authenticated;
grant execute on function public.api_mail_list(text, text, integer) to anon, authenticated;
grant execute on function public.api_mail_read(text, uuid) to anon, authenticated;
grant execute on function public.api_mail_claim(text, uuid) to anon, authenticated;
grant execute on function public.api_mail_delete(text, uuid) to anon, authenticated;
