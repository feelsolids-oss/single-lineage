-- ============================================================================
-- 20270101070000_phase_c22_pin_change.sql
-- Phase C22: 서버 권위 캐릭터 비밀번호(4자리 비밀 인장 PIN) 변경 RPC
--   1) 신규 테이블·컬럼 추가 0건 (코어 16 / 물리 19 테이블 상한 엄수):
--      기존 public.characters(pin_hash, failed_attempts, locked_until) 및 public.sessions 활용.
--   2) api_change_character_pin(p_current_pin, p_new_pin, p_session_token, p_room, p_name):
--      - 인게임 접속 세션(p_session_token) 또는 성문 로그인 화면(p_room + p_name) 양쪽 지원.
--      - 현재 PIN bcrypt(crypt) 검증 및 5회 연속 실패 시 60초 계정 잠금(브루트포스 방어).
--      - 새 4자리 숫자 PIN 형식 및 기존 PIN 재사용(SAME_PIN) 차단 후 bcrypt 재해싱 갱신.
--      - 인게임 변경 시 현재 활성 세션은 무중단 유지하되 타 기기 잔여 세션을 정리하며,
--        성문(비로그인) 변경 시 기존 세션을 일괄 폐기하여 보안성을 보장한다.
--      - audit_log 에 평문 PIN 노출 없이 변경 이벤트(PIN_CHANGED)만 기록한다.
--   3) api_health: Phase C22 스키마 버전 및 pin_change_enabled 메타 노출 (C1~C21 메타 100% 보존).
--
-- [공유 Supabase 불가침 및 멱등성 선언]
-- - 타 앱 보호 테이블 8종은 조회·수정·삭제·권한 변경을 일절 수행하지 않는다.
-- - 신규 테이블 생성 0건, 모든 함수는 CREATE OR REPLACE FUNCTION 으로 100% 멱등 작성.
-- - 모든 SECURITY DEFINER 함수는 SET search_path = public, extensions 를 명시한다.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1) api_health: Phase C22 스키마 버전 및 비밀번호(PIN) 변경 활성화 메타 노출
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
    'schema_version', '20270101070000_phase_c22_pin_change',
    'max_players', 20,
    'active_session_ttl_sec', 90,
    'heartbeat_interval_sec', 25,
    'social_snapshot_readonly', true,
    'single_active_session_enforced', true,
    'trade_stale_save_guard', true,
    'affix_social_transfer_preserved', true,
    'equip_lock_enabled', true,
    'equip_affix_reforge_enabled', true,
    'equip_collection_enabled', true,
    'equip_collection_max_seals', 130,
    'consignment_market_enabled', true,
    'market_max_active_listings', 8,
    'market_base_fee_bps', 500,
    'market_sanctuary_fee_bps', 300,
    'pin_change_enabled', true,
    'max_save_items', 220,
    'map_count', 12,
    'equip_slot_count', 10,
    'equip_affixes_enabled', true,
    'equip_affix_count', 8,
    'drop_codex_enabled', true,
    'shop_max_bulk_qty', 999,
    'shop_catalog_count', 36,
    'craft_max_qty', 99,
    'craft_recipe_count', 23,
    'max_enhance', 30,
    'max_level', 60,
    'enhance_catalyst_enabled', true,
    'enhance_catalyst_from', 7,
    'enhance_catalyst_item_id', 'bound_abyss_crystal',
    'volatile_gear_enabled', true,
    'leap_enhance_scroll_id', 'arcane_leap_scroll',
    'alignment_grades', 5,
    'atonement_neutral_cap', 300,
    'chaos_bounty_tax_bps', 2000,
    'companions_enabled', true,
    'companion_slots', 1,
    'companion_summon_sec', 600,
    'sanctuary_war_enabled', true,
    'sanctuary_war_cycle_sec', 14400,
    'sanctuary_war_active_sec', 1200,
    'sanctuary_holder_discount_pct', 5,
    'tactical_forms_enabled', true,
    'tactical_form_tiers', 6,
    'party_exp_bonus_pct', jsonb_build_object('1', 100, '2', 130, '3', 155, '4', 180)
  );
end;
$$;

-- ----------------------------------------------------------------------------
-- 2) api_change_character_pin: 서버 권위 4자리 비밀 인장(PIN) 변경 RPC
-- ----------------------------------------------------------------------------
create or replace function public.api_change_character_pin(
  p_current_pin text,
  p_new_pin text,
  p_session_token text default null,
  p_room text default null,
  p_name text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_cur_pin text := trim(coalesce(p_current_pin, ''));
  v_new_pin text := trim(coalesce(p_new_pin, ''));
  v_token text := trim(coalesce(p_session_token, ''));
  v_room text := trim(coalesce(p_room, ''));
  v_name text := trim(coalesce(p_name, ''));
  v_token_hash text := null;
  v_mode text := 'session';
  v_now timestamptz := now();
  v_char_id uuid := null;
  v_char public.characters%rowtype;
  v_new_attempts smallint := 0;
  v_until timestamptz := null;
  v_retry_sec integer := 0;
begin
  -- 새 PIN 기본 형식은 잠금 획득 전에도 빠르게 검증하되, 현재 PIN 검증을 반드시 거친다.
  if v_cur_pin !~ '^\d{4}$' then
    return jsonb_build_object(
      'ok', false,
      'code', 'INVALID_CURRENT_PIN',
      'error', '현재 비밀번호(숫자 4자리 PIN)를 정확히 입력해주세요.'
    );
  end if;

  if v_new_pin !~ '^\d{4}$' then
    return jsonb_build_object(
      'ok', false,
      'code', 'INVALID_NEW_PIN',
      'error', '새 비밀번호는 숫자 4자리로 입력해주세요.'
    );
  end if;

  if v_token <> '' then
    v_mode := 'session';
    v_token_hash := encode(extensions.digest(convert_to(v_token, 'UTF8'), 'sha256'), 'hex');

    select s.character_id
      into v_char_id
      from public.sessions s
     where s.token_hash = v_token_hash
       and s.expires_at > v_now
     limit 1;

    if v_char_id is null then
      return jsonb_build_object(
        'ok', false,
        'code', 'INVALID_SESSION',
        'error', '세션이 만료되었거나 유효하지 않습니다. 다시 로그인해주세요.'
      );
    end if;

    select *
      into v_char
      from public.characters c
     where c.id = v_char_id
       and c.deleted_at is null
       for update;

    if not found then
      return jsonb_build_object(
        'ok', false,
        'code', 'INVALID_SESSION',
        'error', '캐릭터 정보를 찾을 수 없습니다.'
      );
    end if;
  else
    v_mode := 'login_gate';
    if char_length(v_room) < 2 or char_length(v_room) > 16 or char_length(v_name) < 2 or char_length(v_name) > 10 then
      return jsonb_build_object(
        'ok', false,
        'code', 'NO_CHARACTER',
        'error', '월드 비밀코드와 캐릭터 이름을 정확히 입력해주세요.'
      );
    end if;

    select *
      into v_char
      from public.characters c
     where c.room_code = v_room
       and lower(c.name) = lower(v_name)
       and c.deleted_at is null
       for update;

    if not found then
      return jsonb_build_object(
        'ok', false,
        'code', 'NO_CHARACTER',
        'error', '해당 월드 비밀코드에서 일치하는 캐릭터를 찾을 수 없습니다.'
      );
    end if;
  end if;

  -- 5회 오류 잠금 상태 확인
  if v_char.locked_until is not null and v_char.locked_until > v_now then
    v_retry_sec := greatest(1, ceil(extract(epoch from (v_char.locked_until - v_now)))::integer);
    return jsonb_build_object(
      'ok', false,
      'code', 'LOCKED',
      'until', v_char.locked_until,
      'retry_after_sec', v_retry_sec,
      'error', format('PIN 5회 오류로 잠금 상태입니다. %s초 후 다시 시도해주세요.', v_retry_sec)
    );
  end if;

  if coalesce(v_char.failed_attempts, 0) >= 5 then
    v_char.failed_attempts := 0;
  end if;

  -- 현재 PIN bcrypt 대조 (불일치 시 브루트포스 방어 카운트 누적)
  if extensions.crypt(v_cur_pin, v_char.pin_hash) <> v_char.pin_hash then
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
        'api_change_character_pin',
        v_char.id,
        jsonb_build_object(
          'event', 'PIN_CHANGE_LOCKED',
          'mode', v_mode,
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
        'until', v_until,
        'error', '현재 비밀번호 5회 오류로 60초간 보호 잠금되었습니다.'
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
        'attempts_left', 5 - v_new_attempts,
        'error', format('현재 비밀번호(PIN)가 일치하지 않습니다. (남은 시도: %s회)', 5 - v_new_attempts)
      );
    end if;
  end if;

  if v_new_pin = v_cur_pin then
    return jsonb_build_object(
      'ok', false,
      'code', 'SAME_PIN',
      'error', '새 비밀번호는 현재 비밀번호와 다른 4자리 숫자로 입력해주세요.'
    );
  end if;

  -- bcrypt 솔트 재발급 및 해시 갱신
  update public.characters
     set pin_hash = extensions.crypt(v_new_pin, extensions.gen_salt('bf')),
         failed_attempts = 0,
         locked_until = null,
         updated_at = v_now
   where id = v_char.id;

  -- 타 세션 정리: 인게임 세션 변경이면 현재 세션은 유지, 성문 변경이면 전체 세션 폐기
  if v_mode = 'session' and v_token_hash is not null then
    delete from public.sessions
     where character_id = v_char.id
       and token_hash <> v_token_hash;
  else
    delete from public.sessions
     where character_id = v_char.id;
  end if;

  insert into public.audit_log (rpc_name, actor_character_id, payload, ok)
  values (
    'api_change_character_pin',
    v_char.id,
    jsonb_build_object(
      'event', 'PIN_CHANGED',
      'mode', v_mode
    ),
    true
  );

  return jsonb_build_object(
    'ok', true,
    'character_id', v_char.id,
    'character_name', v_char.name,
    'room_code', v_char.room_code,
    'mode', v_mode,
    'changed_at', v_now
  );
end;
$$;

-- ----------------------------------------------------------------------------
-- 3) 실행 권한 명시적 회수·부여 및 PostgREST 스키마 캐시 리로드
-- ----------------------------------------------------------------------------
revoke all on function public.api_health() from public;
revoke all on function public.api_change_character_pin(text, text, text, text, text) from public;

grant execute on function public.api_health() to anon, authenticated;
grant execute on function public.api_change_character_pin(text, text, text, text, text) to anon, authenticated;

notify pgrst, 'reload schema';
