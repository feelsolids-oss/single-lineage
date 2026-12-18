-- ============================================================================
-- 0003_pin_and_limits.sql
-- PIN 인증(5회 실패 시 60초 잠금) 및 전광판 속도 제한(30초)·목록 조회 RPC 3종
-- ============================================================================

-- 1) api_auth_character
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
  v_char public.characters%rowtype;
  v_new_attempts smallint;
  v_until timestamptz;
  v_retry_sec int;
  v_token text;
  v_token_hash text;
begin
  if v_room = '' or v_name = '' then
    return jsonb_build_object('ok', false, 'code', 'NO_CHARACTER');
  end if;

  select *
    into v_char
    from public.characters c
   where c.room_code = v_room
     and lower(c.name) = lower(v_name)
     and c.deleted_at is null
     for update;

  if not found then
    return jsonb_build_object('ok', false, 'code', 'NO_CHARACTER');
  end if;

  -- 현재 잠금 중인지 우선 확인
  if v_char.locked_until is not null and v_char.locked_until > now() then
    v_retry_sec := greatest(1, ceil(extract(epoch from (v_char.locked_until - now())))::int);
    return jsonb_build_object(
      'ok', false,
      'code', 'LOCKED',
      'until', v_char.locked_until,
      'retry_after_sec', v_retry_sec
    );
  end if;

  -- 잠금 만료 후 재시도 시 이전 누적 실패 횟수가 5 이상이면 새 사이클로 계산
  if v_char.failed_attempts >= 5 then
    v_char.failed_attempts := 0;
  end if;

  -- PIN 해시 대조
  if v_pin !~ '^\d{4}$' or crypt(v_pin, v_char.pin_hash) <> v_char.pin_hash then
    v_new_attempts := coalesce(v_char.failed_attempts, 0) + 1;

    if v_new_attempts >= 5 then
      v_until := now() + interval '60 seconds';
      update public.characters
         set failed_attempts = v_new_attempts,
             locked_until = v_until,
             updated_at = now()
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
             updated_at = now()
       where id = v_char.id;

      return jsonb_build_object(
        'ok', false,
        'code', 'BAD_PIN',
        'attempts_left', 5 - v_new_attempts
      );
    end if;
  end if;

  -- 인증 성공: 실패 횟수 및 잠금 초기화 + 24바이트 hex 세션 토큰 발급
  update public.characters
     set failed_attempts = 0,
         locked_until = null,
         updated_at = now()
   where id = v_char.id;

  if v_char.account_id is not null then
    update public.accounts
       set last_seen_at = now()
     where id = v_char.account_id;
  end if;

  v_token := encode(gen_random_bytes(24), 'hex');
  v_token_hash := encode(digest(convert_to(v_token, 'UTF8'), 'sha256'), 'hex');

  insert into public.sessions (token_hash, character_id, expires_at)
  values (v_token_hash, v_char.id, now() + interval '30 days');

  insert into public.audit_log (rpc_name, actor_character_id, payload, ok)
  values (
    'api_auth_character',
    v_char.id,
    jsonb_build_object('event', 'AUTH_OK'),
    true
  );

  return jsonb_build_object(
    'ok', true,
    'session_token', v_token,
    'character', jsonb_build_object(
      'id', v_char.id,
      'name', v_char.name,
      'class_id', v_char.class_id,
      'level', v_char.level
    )
  );
end;
$$;

-- 2) api_notice_post
create or replace function public.api_notice_post(
  p_token text,
  p_message text,
  p_tone text default 'gold'
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_token text := trim(coalesce(p_token, ''));
  v_token_hash text;
  v_msg text := trim(coalesce(p_message, ''));
  v_tone text := trim(coalesce(p_tone, 'gold'));
  v_char record;
  v_last_at timestamptz;
  v_retry_sec int;
  v_notice_id bigint;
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

  if char_length(v_msg) < 1 or char_length(v_msg) > 60 then
    return jsonb_build_object('ok', false, 'code', 'INVALID_MESSAGE');
  end if;

  if v_tone not in ('gold', 'red') then
    return jsonb_build_object('ok', false, 'code', 'INVALID_TONE');
  end if;

  -- 동일 캐릭터 30초 내 중복 공지 속도 제한
  select n.created_at
    into v_last_at
    from public.notices n
   where n.character_id = v_char.id
   order by n.created_at desc
   limit 1;

  if v_last_at is not null and v_last_at > (now() - interval '30 seconds') then
    v_retry_sec := greatest(1, ceil(extract(epoch from ((v_last_at + interval '30 seconds') - now())))::int);
    return jsonb_build_object(
      'ok', false,
      'code', 'RATE_LIMITED',
      'retry_after_sec', v_retry_sec
    );
  end if;

  insert into public.notices (room_code, character_id, name_snapshot, tone, message)
  values (v_char.room_code, v_char.id, v_char.name, v_tone, v_msg)
  returning id into v_notice_id;

  return jsonb_build_object(
    'ok', true,
    'notice_id', v_notice_id
  );
end;
$$;

-- 3) api_notice_list
create or replace function public.api_notice_list(
  p_room text,
  p_limit int default 20
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_room text := trim(coalesce(p_room, ''));
  v_limit int := least(greatest(coalesce(p_limit, 20), 1), 25);
  v_list jsonb := '[]'::jsonb;
begin
  if char_length(v_room) < 2 or char_length(v_room) > 16 then
    return jsonb_build_object('ok', false, 'code', 'INVALID_ROOM');
  end if;

  select coalesce(
           jsonb_agg(
             jsonb_build_object(
               'id', sub.id,
               'name', sub.name_snapshot,
               'tone', sub.tone,
               'message', sub.message,
               'created_at', sub.created_at
             )
           ),
           '[]'::jsonb
         )
    into v_list
    from (
      select n.id, n.name_snapshot, n.tone, n.message, n.created_at
        from public.notices n
       where n.room_code = v_room
       order by n.id desc
       limit v_limit
    ) sub;

  return jsonb_build_object(
    'ok', true,
    'room_code', v_room,
    'notices', v_list
  );
end;
$$;

-- ============================================================================
-- 함수 실행 권한 정리: PUBLIC 회수 후 anon, authenticated 에만 GRANT EXECUTE
-- ============================================================================
revoke all on function public.api_auth_character(text, text, text) from public;
revoke all on function public.api_notice_post(text, text, text) from public;
revoke all on function public.api_notice_list(text, int) from public;

grant execute on function public.api_auth_character(text, text, text) to anon, authenticated;
grant execute on function public.api_notice_post(text, text, text) to anon, authenticated;
grant execute on function public.api_notice_list(text, int) to anon, authenticated;
