-- ============================================================================
-- 0005_chat_rpc.sql
-- 발트라 연대기 채팅 저장(api_chat_post) 및 최근 50건 조회(api_chat_list) RPC 2종
-- - 모든 함수는 security definer 및 search_path = public, extensions 고정
-- - public.chat_logs 테이블 자체의 RLS 직접 조회 차단 상태는 그대로 유지
-- ============================================================================

create index if not exists idx_chat_logs_character_created
  on public.chat_logs (character_id, created_at desc);

-- 1) api_chat_post
create or replace function public.api_chat_post(
  p_token text,
  p_channel text default 'room',
  p_message text default ''
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_token text := trim(coalesce(p_token, ''));
  v_token_hash text;
  v_channel text := lower(coalesce(trim(p_channel), 'room'));
  v_clean_msg text;
  v_char record;
  v_recent_count int := 0;
  v_chat_id bigint;
  v_created_at timestamptz;
begin
  if v_token = '' then
    return jsonb_build_object('ok', false, 'code', 'INVALID_SESSION');
  end if;

  v_token_hash := encode(digest(convert_to(v_token, 'UTF8'), 'sha256'), 'hex');

  select c.id, c.room_code, c.name, c.class_id, c.level
    into v_char
    from public.sessions s
    join public.characters c on c.id = s.character_id
   where s.token_hash = v_token_hash
     and s.expires_at > now()
     and c.deleted_at is null
   limit 1;

  if not found then
    return jsonb_build_object('ok', false, 'code', 'INVALID_SESSION');
  end if;

  if v_channel not in ('room', 'all') then
    return jsonb_build_object('ok', false, 'code', 'INVALID_CHANNEL');
  end if;

  v_clean_msg := trim(regexp_replace(coalesce(p_message, ''), '[[:cntrl:]]', '', 'g'));
  if char_length(v_clean_msg) < 1 or char_length(v_clean_msg) > 120 then
    return jsonb_build_object('ok', false, 'code', 'INVALID_MESSAGE');
  end if;

  -- 폭주 제어: 동일 캐릭터 최근 5초 이내 60건 이상 작성 시 차단 (61번째부터 RATE_LIMITED)
  select count(*)::int
    into v_recent_count
    from public.chat_logs cl
   where cl.character_id = v_char.id
     and cl.created_at > (now() - interval '5 seconds');

  if v_recent_count >= 60 then
    return jsonb_build_object(
      'ok', false,
      'code', 'RATE_LIMITED',
      'retry_after_sec', 5
    );
  end if;

  insert into public.chat_logs (room_code, channel, character_id, name_snapshot, message)
  values (v_char.room_code, v_channel, v_char.id, v_char.name, v_clean_msg)
  returning id, created_at into v_chat_id, v_created_at;

  -- 방별 최신 200건 보관 정리
  with old_rows as (
    select cl.id
      from public.chat_logs cl
     where cl.room_code = v_char.room_code
     order by cl.id desc
     offset 200
  ),
  pruned as (
    delete from public.chat_logs target
     using old_rows
     where target.id = old_rows.id
    returning target.id
  )
  select count(*)::int into v_recent_count from pruned;

  return jsonb_build_object(
    'ok', true,
    'chat', jsonb_build_object(
      'id', v_chat_id,
      'room_code', v_char.room_code,
      'channel', v_channel,
      'character_id', v_char.id,
      'name', v_char.name,
      'class_id', v_char.class_id,
      'level', v_char.level,
      'message', v_clean_msg,
      'created_at', v_created_at
    )
  );
end;
$$;

-- 2) api_chat_list
create or replace function public.api_chat_list(
  p_token text,
  p_channel text default 'all',
  p_limit int default 50
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_token text := trim(coalesce(p_token, ''));
  v_token_hash text;
  v_channel text := lower(coalesce(trim(p_channel), 'all'));
  v_limit int := least(greatest(coalesce(p_limit, 50), 1), 50);
  v_char record;
  v_messages jsonb := '[]'::jsonb;
begin
  if v_token = '' then
    return jsonb_build_object('ok', false, 'code', 'INVALID_SESSION');
  end if;

  v_token_hash := encode(digest(convert_to(v_token, 'UTF8'), 'sha256'), 'hex');

  select c.id, c.room_code, c.name
    into v_char
    from public.sessions s
    join public.characters c on c.id = s.character_id
   where s.token_hash = v_token_hash
     and s.expires_at > now()
     and c.deleted_at is null
   limit 1;

  if not found then
    return jsonb_build_object('ok', false, 'code', 'INVALID_SESSION');
  end if;

  if v_channel not in ('room', 'all') then
    return jsonb_build_object('ok', false, 'code', 'INVALID_CHANNEL');
  end if;

  select coalesce(
           jsonb_agg(
             jsonb_build_object(
               'id', sub.id,
               'channel', sub.channel,
               'character_id', sub.character_id,
               'name', sub.name_snapshot,
               'message', sub.message,
               'created_at', sub.created_at
             )
             order by sub.id asc
           ),
           '[]'::jsonb
         )
    into v_messages
    from (
      select
        cl.id,
        cl.channel,
        cl.character_id,
        cl.name_snapshot,
        cl.message,
        cl.created_at
      from public.chat_logs cl
      where cl.room_code = v_char.room_code
        and (
          (v_channel = 'room' and cl.channel = 'room')
          or (v_channel = 'all' and cl.channel in ('room', 'all'))
        )
      order by cl.id desc
      limit v_limit
    ) sub;

  return jsonb_build_object(
    'ok', true,
    'room_code', v_char.room_code,
    'messages', coalesce(v_messages, '[]'::jsonb)
  );
end;
$$;

revoke all on function public.api_chat_post(text, text, text) from public;
revoke all on function public.api_chat_list(text, text, int) from public;

grant execute on function public.api_chat_post(text, text, text) to anon, authenticated;
grant execute on function public.api_chat_list(text, text, int) to anon, authenticated;
