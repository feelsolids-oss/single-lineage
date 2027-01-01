-- ============================================================================
-- 20270101020000_phase_c16_session_and_item_integrity.sql
-- Phase C16: 단일 활성 세션 강제 · 거래-저장 덮어쓰기 차단 · 220슬롯 수용 · 감정 옵션(affix_id) 전 경로 보존
--   1) api_auth_character: 신규 로그인 시 동일 캐릭터의 기존 만료 전 세션을 일괄 무효화하여
--      멀티탭/다중 기기 동시 저장으로 인한 크로니아·강화·장비 롤백(덮어쓰기)을 원천 차단
--   2) api_get_character: server_time 타임스탬프 반환 추가 (클라이언트 거래 동기화 기준 시각)
--   3) api_save_progress:
--      - items 배열 수용 상한 150 -> 220 상향 (10장착 + 50소모품 + 50가방장비 + 100창고 = 최대 210건)
--      - last_synced_at 기준 이후 체결된 1:1 거래가 존재할 경우 TRADE_SETTLED_RELOAD_REQUIRED 반환하여
--        미동기화 클라이언트의 자동저장이 방금 거래로 수령한 아이템을 삭제·덮어쓰는 현상 원천 차단
--      - server_state.synced_at 반환 추가
--   4) api_trade_confirm: SET search_path = public, extensions 고정 및 분할 지급 분기 affix_id 보존
--   5) api_learn_skill_tome / api_unlock_companion: 반환 items/warehouse JSONB에 affix_id 포함
--   6) api_health: Phase C16 스키마 버전 및 정합성 메타 노출 (C1~C15 메타 100% 보존)
--
-- [공유 Supabase 불가침 및 멱등성 선언]
-- - 타 앱 보호 테이블 8종은 조회·수정·삭제·권한 변경을 일절 수행하지 않는다.
-- - 신규 테이블 생성 0건, 모든 함수는 CREATE OR REPLACE + SET search_path = public, extensions 명시.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1) api_health: Phase C16 스키마 버전 및 정합성 가드 메타 노출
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
    'schema_version', '20270101020000_phase_c16_session_and_item_integrity',
    'max_players', 20,
    'active_session_ttl_sec', 90,
    'heartbeat_interval_sec', 25,
    'social_snapshot_readonly', true,
    'single_active_session_enforced', true,
    'trade_stale_save_guard', true,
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
-- 2) api_auth_character: 신규 인증 시 동일 캐릭터의 기존 세션 일괄 만료 (단일 활성 세션 강제)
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
  v_align_score int := 500;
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

  insert into public.alignments (character_id, value, alignment_score, pk_count, lawful_kills)
  values (v_char.id, 500, 500, 0, 0)
  on conflict (character_id) do nothing;

  select least(1000, greatest(0, coalesce(a.alignment_score, a.value, 500)))
    into v_align_score
    from public.alignments a
   where a.character_id = v_char.id;
  v_align_score := coalesce(v_align_score, 500);

  -- [Phase C16] 동일 캐릭터의 기존 세션을 모두 폐기하여 멀티탭/구세션 덮어쓰기 원천 차단
  delete from public.sessions
   where character_id = v_char.id;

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
      'level', v_char.level,
      'unlocked_skills', coalesce(v_char.unlocked_skills, '[]'::jsonb),
      'unlocked_companions', coalesce(v_char.unlocked_companions, '[]'::jsonb),
      'active_companion_id', v_char.active_companion_id,
      'alignment_score', v_align_score,
      'alignment_tier', public.get_alignment_tier(v_align_score),
      'alignment_grade', public.get_alignment_grade5(v_align_score),
      'alignment_label', public.get_alignment_grade_label(v_align_score)
    )
  );
end;
$$;

-- ----------------------------------------------------------------------------
-- 3) api_get_character: server_time 타임스탬프 포함 (C1~C14 필드 100% 보존)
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

  v_token_hash := encode(extensions.digest(convert_to(v_token, 'UTF8'), 'sha256'), 'hex');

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
    coalesce(c.unlocked_skills, '[]'::jsonb) as unlocked_skills,
    coalesce(c.unlocked_companions, '[]'::jsonb) as unlocked_companions,
    c.active_companion_id,
    coalesce(c.active_tempo_buffs, '{}'::jsonb) as active_tempo_buffs,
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

  select least(1000, greatest(0, coalesce(a.alignment_score, a.value, 500))),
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
               'bound', ci.bound,
               'affix_id', ci.affix_id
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
               'bound', ci.bound,
               'affix_id', ci.affix_id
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
           'role', gm.role,
           'is_sanctuary_holder', (g.sanctuary_holder_until is not null and g.sanctuary_holder_until > v_now),
           'sanctuary_holder_until', g.sanctuary_holder_until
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
    'server_time', v_now,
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
      'unlocked_skills', coalesce(v_char.unlocked_skills, '[]'::jsonb),
      'unlocked_companions', coalesce(v_char.unlocked_companions, '[]'::jsonb),
      'active_companion_id', v_char.active_companion_id,
      'active_tempo_buffs', coalesce(v_char.active_tempo_buffs, '{}'::jsonb),
      'created_at', v_char.created_at,
      'updated_at', v_char.updated_at
    ),
    'alignment', v_alignment,
    'alignment_detail', jsonb_build_object(
      'alignment_score', v_alignment,
      'tier', public.get_alignment_tier(v_alignment),
      'grade', public.get_alignment_grade5(v_alignment),
      'grade_label', public.get_alignment_grade_label(v_alignment),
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
-- 4) api_save_progress: 거래 체결 이후 미동기화 저장 차단(TRADE_SETTLED_RELOAD_REQUIRED)
--    및 items 배열 수용 상한 150 -> 220 확장 (C1~C14 규칙 100% 보존)
-- ----------------------------------------------------------------------------
create or replace function public.api_save_progress(
  p_token text,
  p_patch jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_token text := trim(coalesce(p_token, ''));
  v_token_hash text;
  v_now timestamptz := now();
  v_char_id uuid;
  v_char public.characters%rowtype;
  v_cur_alignment int := 500;
  v_client_synced_at timestamptz := null;

  v_new_level smallint;
  v_new_exp bigint;
  v_new_cur bigint;
  v_new_warehouse_cur bigint;
  v_new_stat_points smallint;
  v_new_last_map text;
  v_new_zone_id text;
  v_cand_map text;
  v_new_last_x int;
  v_new_last_y int;
  v_new_hp int;
  v_new_max_hp int;
  v_new_client_prefs jsonb;
  v_new_alignment int;
  v_new_power_score int;
  v_new_active_companion_id text;
  v_cand_companion text;
  v_cur_companions jsonb := '[]'::jsonb;
  v_new_active_tempo_buffs jsonb := '{}'::jsonb;
  v_raw_tempo jsonb;
  v_tb_s1_until bigint := 0;
  v_tb_s2_id text := null;
  v_tb_s2_until bigint := 0;
  v_tb_form_id text := null;
  v_tb_form_until bigint := 0;
  v_tb_pref_id text := 'auto_highest';
  v_tb_form_req_lv int := 1;
  v_is_sanctuary_holder boolean := false;
  v_enhance_sum int := 0;
  v_st record;
  v_explicit_hp int := null;
  v_has_explicit_hp boolean := false;

  v_accepted text[] := array[]::text[];
  v_rejected text[] := array[]::text[];
  v_key text;

  v_tmp_int int;
  v_tmp_bigint bigint;
  v_cand_cur bigint;
  v_cand_wh bigint;
  v_cur_ok boolean := false;
  v_wh_ok boolean := false;

  v_items_valid boolean := true;
  v_elem jsonb;
  v_item_id text;
  v_item_enhance int;
  v_item_qty int;
  v_item_bag_slot int;
  v_item_equip_slot text;
  v_item_equipped boolean;
  v_item_durability int;
  v_item_bound boolean;
  v_item_affix_id text;
  v_req_equip_lv int;
  v_seen_equip_slots text[] := array[]::text[];
begin
  if v_token = '' then
    return jsonb_build_object('ok', false, 'code', 'INVALID_SESSION');
  end if;

  if p_patch is null or jsonb_typeof(p_patch) <> 'object' then
    return jsonb_build_object('ok', false, 'code', 'INVALID_PATCH');
  end if;

  v_token_hash := encode(extensions.digest(convert_to(v_token, 'UTF8'), 'sha256'), 'hex');

  select s.character_id
    into v_char_id
    from public.sessions s
   where s.token_hash = v_token_hash
     and s.expires_at > v_now
   limit 1;

  if v_char_id is null then
    return jsonb_build_object('ok', false, 'code', 'INVALID_SESSION');
  end if;

  select *
    into v_char
    from public.characters c
   where c.id = v_char_id
     and c.deleted_at is null
     for update;

  if not found then
    return jsonb_build_object('ok', false, 'code', 'INVALID_SESSION');
  end if;

  -- [Phase C16] 거래 체결 후 미동기화 클라이언트의 자동저장으로 거래 아이템이 증발하는 경합 원천 차단
  if p_patch ? 'last_synced_at' and jsonb_typeof(p_patch->'last_synced_at') = 'string' then
    begin
      v_client_synced_at := (p_patch->>'last_synced_at')::timestamptz;
    exception when others then
      v_client_synced_at := null;
    end;
  end if;

  if v_client_synced_at is not null and (p_patch ? 'items' or p_patch ? 'cur') then
    if exists (
      select 1
        from public.trades t
       where t.status in ('completed', 'done')
         and t.completed_at is not null
         and t.completed_at > v_client_synced_at
         and (
           coalesce(t.initiator_character_id, t.a_character_id) = v_char.id
           or coalesce(t.partner_character_id, t.b_character_id) = v_char.id
         )
    ) then
      return jsonb_build_object(
        'ok', false,
        'code', 'TRADE_SETTLED_RELOAD_REQUIRED',
        'error', '체결된 1:1 거래 내역을 먼저 동기화해야 합니다.',
        'server_time', v_now
      );
    end if;
  end if;

  select coalesce(a.alignment_score, a.value, 500)
    into v_cur_alignment
    from public.alignments a
   where a.character_id = v_char.id;
  v_cur_alignment := coalesce(v_cur_alignment, 500);

  v_cur_companions := case
    when v_char.unlocked_companions is not null and jsonb_typeof(v_char.unlocked_companions) = 'array'
      then v_char.unlocked_companions
    else '[]'::jsonb
  end;

  select exists (
    select 1
      from public.guild_members gm
      join public.guilds g on g.id = gm.guild_id
     where gm.character_id = v_char.id
       and gm.status = 'joined'
       and g.status = 'active'
       and g.sanctuary_holder_until is not null
       and g.sanctuary_holder_until > v_now
  ) into v_is_sanctuary_holder;

  v_new_level := v_char.level;
  v_new_exp := v_char.exp;
  v_new_cur := v_char.cur;
  v_new_warehouse_cur := v_char.warehouse_cur;
  v_new_stat_points := v_char.stat_points;
  v_new_last_map := v_char.last_map;
  v_new_zone_id := coalesce(nullif(btrim(v_char.zone_id), ''), v_char.last_map, 'whisper_isle');
  v_new_last_x := v_char.last_x;
  v_new_last_y := v_char.last_y;
  v_new_hp := v_char.hp;
  v_new_max_hp := v_char.max_hp;
  v_new_client_prefs := v_char.client_prefs;
  v_new_alignment := v_cur_alignment;
  v_new_active_companion_id := v_char.active_companion_id;
  v_new_active_tempo_buffs := case
    when v_char.active_tempo_buffs is not null and jsonb_typeof(v_char.active_tempo_buffs) = 'object'
      then v_char.active_tempo_buffs
    else '{}'::jsonb
  end;

  for v_key in select jsonb_object_keys(p_patch)
  loop
    if v_key not in (
      'level', 'exp', 'cur', 'warehouse_cur',
      'last_map', 'zone_id', 'last_x', 'last_y', 'stat_points',
      'hp', 'max_hp', 'alignment', 'items', 'client_prefs',
      'active_companion_id', 'active_tempo_buffs', 'last_synced_at'
    ) then
      v_rejected := array_append(v_rejected, v_key);
    end if;
  end loop;

  if p_patch ? 'active_companion_id' then
    if jsonb_typeof(p_patch->'active_companion_id') = 'null' then
      v_new_active_companion_id := null;
      v_accepted := array_append(v_accepted, 'active_companion_id');
    elsif jsonb_typeof(p_patch->'active_companion_id') = 'string' then
      v_cand_companion := trim(p_patch->>'active_companion_id');
      if v_cand_companion = '' then
        v_new_active_companion_id := null;
        v_accepted := array_append(v_accepted, 'active_companion_id');
      elsif v_cand_companion in (
              'ash_wolf_familiar',
              'abyss_bone_sentinel',
              'verdant_wind_spirit',
              'hellfire_ember_spirit'
            )
            and v_cur_companions @> to_jsonb(v_cand_companion) then
        v_new_active_companion_id := v_cand_companion;
        v_accepted := array_append(v_accepted, 'active_companion_id');
      else
        v_rejected := array_append(v_rejected, 'active_companion_id');
      end if;
    else
      v_rejected := array_append(v_rejected, 'active_companion_id');
    end if;
  end if;

  if p_patch ? 'level' then
    begin
      if jsonb_typeof(p_patch->'level') = 'number' then
        v_tmp_int := (p_patch->>'level')::int;
        if v_tmp_int between 1 and 60 and v_tmp_int >= v_char.level then
          v_new_level := v_tmp_int::smallint;
          v_accepted := array_append(v_accepted, 'level');
        else
          v_rejected := array_append(v_rejected, 'level');
        end if;
      else
        v_rejected := array_append(v_rejected, 'level');
      end if;
    exception when others then
      v_rejected := array_append(v_rejected, 'level');
    end;
  end if;

  if p_patch ? 'exp' then
    begin
      if jsonb_typeof(p_patch->'exp') = 'number' then
        v_tmp_bigint := round((p_patch->>'exp')::numeric)::bigint;
        if v_tmp_bigint >= 0
           and v_tmp_bigint <= 200000000
           and (v_tmp_bigint - v_char.exp) <= 50000000 then
          v_new_exp := v_tmp_bigint;
          v_accepted := array_append(v_accepted, 'exp');
        else
          v_rejected := array_append(v_rejected, 'exp');
        end if;
      else
        v_rejected := array_append(v_rejected, 'exp');
      end if;
    exception when others then
      v_rejected := array_append(v_rejected, 'exp');
    end;
  end if;

  if v_new_level >= 60 then
    v_new_level := 60;
    v_new_exp := 0;
  end if;

  if p_patch ? 'active_tempo_buffs' then
    begin
      if jsonb_typeof(p_patch->'active_tempo_buffs') = 'object'
         and octet_length((p_patch->'active_tempo_buffs')::text) <= 2048 then
        v_raw_tempo := p_patch->'active_tempo_buffs';

        if jsonb_typeof(v_raw_tempo->'stage1UntilMs') = 'number' then
          v_tb_s1_until := greatest(0::bigint, round((v_raw_tempo->>'stage1UntilMs')::numeric)::bigint);
        else
          v_tb_s1_until := 0;
        end if;

        v_tb_s2_id := null;
        if jsonb_typeof(v_raw_tempo->'stage2ItemId') = 'string' then
          v_tb_s2_id := trim(v_raw_tempo->>'stage2ItemId');
          if not (
               (v_tb_s2_id = 'valor_draught' and v_char.class_id in ('knight', 'dark'))
            or (v_tb_s2_id = 'gale_essence' and v_char.class_id = 'elf')
            or (v_tb_s2_id = 'arcane_focus_tonic' and v_char.class_id = 'wizard')
          ) then
            v_tb_s2_id := null;
          end if;
        end if;

        if v_tb_s2_id is not null and jsonb_typeof(v_raw_tempo->'stage2UntilMs') = 'number' then
          v_tb_s2_until := greatest(0::bigint, round((v_raw_tempo->>'stage2UntilMs')::numeric)::bigint);
          if v_tb_s2_until = 0 then
            v_tb_s2_id := null;
          end if;
        else
          v_tb_s2_id := null;
          v_tb_s2_until := 0;
        end if;

        v_tb_form_id := null;
        if jsonb_typeof(v_raw_tempo->'activeFormId') = 'string' then
          v_tb_form_id := trim(v_raw_tempo->>'activeFormId');
          v_tb_form_req_lv := case v_tb_form_id
            when 'form_vanguard_recruit' then 1
            when 'form_iron_hound' then 15
            when 'form_ashen_stalker' then 30
            when 'form_crimson_warden' then 45
            when 'form_abyss_reaper' then 52
            when 'form_valtra_archon' then 60
            else 999
          end;
          if v_tb_form_req_lv > v_new_level then
            v_tb_form_id := null;
          end if;
        end if;

        if v_tb_form_id is not null and jsonb_typeof(v_raw_tempo->'formUntilMs') = 'number' then
          v_tb_form_until := greatest(0::bigint, round((v_raw_tempo->>'formUntilMs')::numeric)::bigint);
          if v_tb_form_until = 0 then
            v_tb_form_id := null;
          end if;
        else
          v_tb_form_id := null;
          v_tb_form_until := 0;
        end if;

        v_tb_pref_id := 'auto_highest';
        if jsonb_typeof(v_raw_tempo->'preferredFormId') = 'string' then
          v_tb_pref_id := trim(v_raw_tempo->>'preferredFormId');
          if v_tb_pref_id not in (
               'auto_highest',
               'form_vanguard_recruit',
               'form_iron_hound',
               'form_ashen_stalker',
               'form_crimson_warden',
               'form_abyss_reaper',
               'form_valtra_archon'
             ) then
            v_tb_pref_id := 'auto_highest';
          end if;
        end if;

        v_new_active_tempo_buffs := jsonb_build_object(
          'stage1UntilMs', v_tb_s1_until,
          'stage2ItemId', v_tb_s2_id,
          'stage2UntilMs', v_tb_s2_until,
          'activeFormId', v_tb_form_id,
          'formUntilMs', v_tb_form_until,
          'preferredFormId', v_tb_pref_id
        );
        v_accepted := array_append(v_accepted, 'active_tempo_buffs');
      else
        v_rejected := array_append(v_rejected, 'active_tempo_buffs');
      end if;
    exception when others then
      v_rejected := array_append(v_rejected, 'active_tempo_buffs');
    end;
  end if;

  v_cand_cur := v_char.cur;
  v_cand_wh := v_char.warehouse_cur;

  if p_patch ? 'cur' then
    begin
      if jsonb_typeof(p_patch->'cur') = 'number' then
        v_tmp_bigint := round((p_patch->>'cur')::numeric)::bigint;
        if v_tmp_bigint >= 0 and v_tmp_bigint <= 999999999 then
          v_cand_cur := v_tmp_bigint;
          v_cur_ok := true;
        else
          v_rejected := array_append(v_rejected, 'cur');
        end if;
      else
        v_rejected := array_append(v_rejected, 'cur');
      end if;
    exception when others then
      v_rejected := array_append(v_rejected, 'cur');
    end;
  end if;

  if p_patch ? 'warehouse_cur' then
    begin
      if jsonb_typeof(p_patch->'warehouse_cur') = 'number' then
        v_tmp_bigint := round((p_patch->>'warehouse_cur')::numeric)::bigint;
        if v_tmp_bigint >= 0 and v_tmp_bigint <= 999999999 then
          v_cand_wh := v_tmp_bigint;
          v_wh_ok := true;
        else
          v_rejected := array_append(v_rejected, 'warehouse_cur');
        end if;
      else
        v_rejected := array_append(v_rejected, 'warehouse_cur');
      end if;
    exception when others then
      v_rejected := array_append(v_rejected, 'warehouse_cur');
    end;
  end if;

  if v_cur_ok or v_wh_ok then
    if ((v_cand_cur + v_cand_wh) - (v_char.cur + v_char.warehouse_cur)) <= 20000000 then
      if v_cur_ok then
        v_new_cur := v_cand_cur;
        v_accepted := array_append(v_accepted, 'cur');
      end if;
      if v_wh_ok then
        v_new_warehouse_cur := v_cand_wh;
        v_accepted := array_append(v_accepted, 'warehouse_cur');
      end if;
    else
      if v_cur_ok then v_rejected := array_append(v_rejected, 'cur'); end if;
      if v_wh_ok then v_rejected := array_append(v_rejected, 'warehouse_cur'); end if;
    end if;
  end if;

  if p_patch ? 'last_map' then
    if jsonb_typeof(p_patch->'last_map') = 'string' then
      v_cand_map := trim(p_patch->>'last_map');
      if v_cand_map in (
           'whisper_isle', 'village', 'dawn_meadow', 'ash_forest', 'forest',
           'waveend_isle', 'wind_plain', 'scale_valley', 'dragon_valley', 'hellfire_plain',
           'forgotten_crypt_b1', 'abyss_labyrinth_1f', 'forgotten_crypt_b2', 'abyss_altar_b3',
           'sanctuary_citadel', 'black_scale_canyon', 'ashen_wyrm_lair'
         ) then
        v_new_last_map := case
          when v_cand_map = 'village' then 'whisper_isle'
          when v_cand_map = 'forest' then 'ash_forest'
          else v_cand_map
        end;
        v_new_zone_id := v_new_last_map;
        v_accepted := array_append(v_accepted, 'last_map');
      else
        v_rejected := array_append(v_rejected, 'last_map');
      end if;
    else
      v_rejected := array_append(v_rejected, 'last_map');
    end if;
  end if;

  if p_patch ? 'zone_id' then
    if jsonb_typeof(p_patch->'zone_id') = 'string' then
      v_cand_map := trim(p_patch->>'zone_id');
      if v_cand_map in (
           'whisper_isle', 'village', 'dawn_meadow', 'ash_forest', 'forest',
           'waveend_isle', 'wind_plain', 'scale_valley', 'dragon_valley', 'hellfire_plain',
           'forgotten_crypt_b1', 'abyss_labyrinth_1f', 'forgotten_crypt_b2', 'abyss_altar_b3',
           'sanctuary_citadel', 'black_scale_canyon', 'ashen_wyrm_lair'
         ) then
        v_new_zone_id := case
          when v_cand_map = 'village' then 'whisper_isle'
          when v_cand_map = 'forest' then 'ash_forest'
          else v_cand_map
        end;
        if not (p_patch ? 'last_map') then
          v_new_last_map := v_new_zone_id;
        end if;
        v_accepted := array_append(v_accepted, 'zone_id');
      else
        v_rejected := array_append(v_rejected, 'zone_id');
      end if;
    else
      v_rejected := array_append(v_rejected, 'zone_id');
    end if;
  end if;

  if p_patch ? 'last_x' then
    begin
      if jsonb_typeof(p_patch->'last_x') in ('number', 'string') then
        v_tmp_int := round((p_patch->>'last_x')::numeric)::int;
        if v_tmp_int between 0 and 200 then
          v_new_last_x := v_tmp_int;
          v_accepted := array_append(v_accepted, 'last_x');
        else
          v_rejected := array_append(v_rejected, 'last_x');
        end if;
      else
        v_rejected := array_append(v_rejected, 'last_x');
      end if;
    exception when others then
      v_rejected := array_append(v_rejected, 'last_x');
    end;
  end if;

  if p_patch ? 'last_y' then
    begin
      if jsonb_typeof(p_patch->'last_y') in ('number', 'string') then
        v_tmp_int := round((p_patch->>'last_y')::numeric)::int;
        if v_tmp_int between 0 and 200 then
          v_new_last_y := v_tmp_int;
          v_accepted := array_append(v_accepted, 'last_y');
        else
          v_rejected := array_append(v_rejected, 'last_y');
        end if;
      else
        v_rejected := array_append(v_rejected, 'last_y');
      end if;
    exception when others then
      v_rejected := array_append(v_rejected, 'last_y');
    end;
  end if;

  if p_patch ? 'stat_points' then
    begin
      if jsonb_typeof(p_patch->'stat_points') = 'number' then
        v_tmp_int := (p_patch->>'stat_points')::int;
        if v_tmp_int between 0 and 600 then
          v_new_stat_points := v_tmp_int::smallint;
          v_accepted := array_append(v_accepted, 'stat_points');
        else
          v_rejected := array_append(v_rejected, 'stat_points');
        end if;
      else
        v_rejected := array_append(v_rejected, 'stat_points');
      end if;
    exception when others then
      v_rejected := array_append(v_rejected, 'stat_points');
    end;
  end if;

  if p_patch ? 'alignment' then
    begin
      if jsonb_typeof(p_patch->'alignment') = 'number' then
        v_tmp_int := round((p_patch->>'alignment')::numeric)::int;
        if v_tmp_int between 0 and 1000 then
          v_new_alignment := v_tmp_int;
          insert into public.alignments (character_id, value, alignment_score, updated_at)
          values (v_char.id, v_new_alignment, v_new_alignment, v_now)
          on conflict (character_id)
          do update set
            value = excluded.value,
            alignment_score = excluded.alignment_score,
            updated_at = v_now;
          v_accepted := array_append(v_accepted, 'alignment');
        else
          v_rejected := array_append(v_rejected, 'alignment');
        end if;
      else
        v_rejected := array_append(v_rejected, 'alignment');
      end if;
    exception when others then
      v_rejected := array_append(v_rejected, 'alignment');
    end;
  end if;

  if p_patch ? 'client_prefs' then
    if jsonb_typeof(p_patch->'client_prefs') = 'object'
       and octet_length((p_patch->'client_prefs')::text) <= 8192 then
      v_new_client_prefs := p_patch->'client_prefs';
      if jsonb_typeof(v_new_client_prefs->'hp') = 'number' then
        v_explicit_hp := round((v_new_client_prefs->>'hp')::numeric)::int;
        v_has_explicit_hp := true;
      end if;
      v_accepted := array_append(v_accepted, 'client_prefs');
    else
      v_rejected := array_append(v_rejected, 'client_prefs');
    end if;
  end if;

  if p_patch ? 'max_hp' then
    if jsonb_typeof(p_patch->'max_hp') = 'number'
       and round((p_patch->>'max_hp')::numeric)::int between 1 and 100000 then
      v_accepted := array_append(v_accepted, 'max_hp');
    else
      v_rejected := array_append(v_rejected, 'max_hp');
    end if;
  end if;

  if p_patch ? 'hp' then
    begin
      if jsonb_typeof(p_patch->'hp') = 'number' then
        v_tmp_int := round((p_patch->>'hp')::numeric)::int;
        if v_tmp_int between 0 and 100000 then
          v_explicit_hp := v_tmp_int;
          v_has_explicit_hp := true;
          v_accepted := array_append(v_accepted, 'hp');
        else
          v_rejected := array_append(v_rejected, 'hp');
        end if;
      else
        v_rejected := array_append(v_rejected, 'hp');
      end if;
    exception when others then
      v_rejected := array_append(v_rejected, 'hp');
    end;
  end if;

  -- items 검증 및 원자적 교체 (최대 220건: 10장착 + 50소모품 + 50가방장비 + 100창고장비)
  if p_patch ? 'items' then
    begin
      if jsonb_typeof(p_patch->'items') <> 'array'
         or jsonb_array_length(p_patch->'items') > 220 then
        v_items_valid := false;
      else
        for v_elem in select jsonb_array_elements(p_patch->'items')
        loop
          if jsonb_typeof(v_elem) <> 'object' then
            v_items_valid := false;
            exit;
          end if;

          v_item_id := trim(coalesce(v_elem->>'item_id', ''));
          v_item_enhance := coalesce((v_elem->>'enhance')::int, 0);
          v_item_qty := coalesce((v_elem->>'qty')::int, 1);
          v_item_equipped := coalesce((v_elem->>'equipped')::boolean, false);
          v_item_equip_slot := nullif(trim(coalesce(v_elem->>'equip_slot', '')), '');
          v_item_affix_id := nullif(lower(trim(coalesce(v_elem->>'affix_id', ''))), '');
          v_item_bag_slot := case
            when v_elem ? 'bag_slot' and jsonb_typeof(v_elem->'bag_slot') <> 'null'
              then (v_elem->>'bag_slot')::int
            else null
          end;

          if v_item_id = '' or char_length(v_item_id) > 64 or v_item_id !~ '^[a-z0-9_]+$' then
            v_items_valid := false;
            exit;
          end if;

          if v_item_enhance < 0 or v_item_enhance > 30 then
            v_items_valid := false;
            exit;
          end if;

          if v_item_qty < 1 or v_item_qty > 9999 then
            v_items_valid := false;
            exit;
          end if;

          if v_item_affix_id is not null and v_item_affix_id not in (
               'keen', 'fierce', 'sturdy', 'vital',
               'arcane', 'vampiric', 'avarice', 'warding'
             ) then
            v_items_valid := false;
            exit;
          end if;

          if v_item_id in (
               'bound_abyss_crystal',
               'soul_bond_stone',
               'contract_ash_wolf',
               'contract_bone_sentinel',
               'contract_wind_spirit',
               'contract_ember_spirit',
               'swift_elixir',
               'valor_draught',
               'gale_essence',
               'arcane_focus_tonic',
               'form_imprint_scroll',
               'abyssal_bone_shard',
               'arcane_leap_scroll',
               'black_wyrm_scale',
               'archwyrm_flame_heart'
             )
             and (v_item_equipped or v_item_equip_slot is not null or v_item_enhance <> 0 or v_item_affix_id is not null) then
            v_items_valid := false;
            exit;
          end if;

          if not v_item_equipped and v_item_equip_slot is null and v_item_affix_id is not null then
            v_items_valid := false;
            exit;
          end if;

          if v_item_equip_slot is not null and v_item_equip_slot not in (
               'weapon', 'sub', 'helm', 'armor',
               'cloak', 'gloves', 'boots',
               'ring', 'ring1', 'ring2', 'necklace'
             ) then
            v_items_valid := false;
            exit;
          end if;

          if v_item_bag_slot is not null and (v_item_bag_slot < 0 or v_item_bag_slot > 199) then
            v_items_valid := false;
            exit;
          end if;

          if v_item_equipped then
            v_req_equip_lv := case v_item_id
              when 'cloak_abyss_veil' then 42
              when 'ancient_skull_helm' then 44
              when 'ring_abyss_seal' then 45
              when 'bonecarved_greatsword' then 45
              when 'bonecarved_longbow' then 45
              when 'wraithbone_staff' then 45
              when 'shadowbone_twinblade' then 45
              when 'ancient_bone_armor' then 46
              when 'boots_ash_strider' then 46
              when 'gloves_wyrm_grip' then 48
              when 'neck_archwyrm_fang' then 54
              when 'wyrmscale_crest_helm' then 55
              when 'wyrmscale_plate_armor' then 56
              when 'archwyrm_heart_aegis' then 57
              else 1
            end;
            if v_new_level < v_req_equip_lv then
              v_items_valid := false;
              exit;
            end if;

            if v_item_equip_slot is null
               or v_item_equip_slot = 'ring'
               or v_item_equip_slot = any(v_seen_equip_slots) then
              v_items_valid := false;
              exit;
            end if;
            v_seen_equip_slots := array_append(v_seen_equip_slots, v_item_equip_slot);
          end if;
        end loop;
      end if;
    exception when others then
      v_items_valid := false;
    end;

    if v_items_valid then
      delete from public.character_items where character_id = v_char.id;

      for v_elem in select jsonb_array_elements(p_patch->'items')
      loop
        v_item_id := trim(v_elem->>'item_id');
        v_item_enhance := coalesce((v_elem->>'enhance')::int, 0);
        v_item_qty := coalesce((v_elem->>'qty')::int, 1);
        v_item_equipped := coalesce((v_elem->>'equipped')::boolean, false);
        v_item_equip_slot := nullif(trim(coalesce(v_elem->>'equip_slot', '')), '');
        v_item_affix_id := nullif(lower(trim(coalesce(v_elem->>'affix_id', ''))), '');
        v_item_bag_slot := case
          when v_elem ? 'bag_slot' and jsonb_typeof(v_elem->'bag_slot') <> 'null'
            then (v_elem->>'bag_slot')::int
          else null
        end;
        v_item_durability := least(greatest(coalesce((v_elem->>'durability')::int, 100), 0), 200);
        v_item_bound := coalesce((v_elem->>'bound')::boolean, false) or (v_item_id = 'bound_abyss_crystal');

        insert into public.character_items (
          character_id,
          item_id,
          enhance,
          qty,
          bag_slot,
          equip_slot,
          equipped,
          durability,
          bound,
          affix_id
        )
        values (
          v_char.id,
          v_item_id,
          v_item_enhance::smallint,
          v_item_qty,
          v_item_bag_slot::smallint,
          v_item_equip_slot,
          v_item_equipped,
          v_item_durability::smallint,
          v_item_bound,
          v_item_affix_id
        );
      end loop;

      v_accepted := array_append(v_accepted, 'items');
    else
      v_rejected := array_append(v_rejected, 'items');
    end if;
  end if;

  update public.characters
     set level = v_new_level
   where id = v_char.id;

  select * into v_st from public.calc_character_combat_stats(v_char.id);
  v_new_max_hp := greatest(1, coalesce(v_st.max_hp, 240));
  if v_is_sanctuary_holder then
    v_new_max_hp := greatest(1, floor(v_new_max_hp::numeric * 1.03)::int);
  end if;

  if v_has_explicit_hp then
    v_new_hp := least(v_new_max_hp, greatest(0, v_explicit_hp));
  elsif v_new_level > v_char.level then
    v_new_hp := v_new_max_hp;
  else
    v_new_hp := least(v_new_max_hp, greatest(1, coalesce(v_char.hp, v_new_max_hp)));
  end if;

  if p_patch ? 'hp' and 'hp' = any(v_accepted) then
    v_new_client_prefs := jsonb_set(
      coalesce(v_new_client_prefs, '{}'::jsonb),
      '{hp}',
      to_jsonb(v_new_hp),
      true
    );
  end if;

  select coalesce(sum(ci.enhance), 0)::int
    into v_enhance_sum
    from public.character_items ci
   where ci.character_id = v_char.id
     and ci.equipped = true;

  v_new_power_score := (v_new_level::int * 120) + (v_enhance_sum * 45);

  update public.characters
     set level = v_new_level,
         exp = v_new_exp,
         cur = v_new_cur,
         warehouse_cur = v_new_warehouse_cur,
         stat_points = v_new_stat_points,
         last_map = v_new_last_map,
         zone_id = v_new_zone_id,
         last_x = v_new_last_x,
         last_y = v_new_last_y,
         hp = v_new_hp,
         max_hp = v_new_max_hp,
         client_prefs = v_new_client_prefs,
         power_score = v_new_power_score,
         active_companion_id = v_new_active_companion_id,
         active_tempo_buffs = v_new_active_tempo_buffs,
         updated_at = v_now
   where id = v_char.id;

  if v_new_level <> v_char.level
     or v_new_cur <> v_char.cur
     or v_new_warehouse_cur <> v_char.warehouse_cur
     or v_new_active_companion_id is distinct from v_char.active_companion_id
     or v_new_active_tempo_buffs is distinct from v_char.active_tempo_buffs
     or 'items' = any(v_accepted)
     or array_length(v_rejected, 1) > 0 then
    insert into public.audit_log (rpc_name, actor_character_id, payload, ok)
    values (
      'api_save_progress',
      v_char.id,
      jsonb_build_object(
        'before', jsonb_build_object(
          'level', v_char.level,
          'exp', v_char.exp,
          'cur', v_char.cur,
          'warehouse_cur', v_char.warehouse_cur,
          'power_score', v_char.power_score,
          'active_companion_id', v_char.active_companion_id,
          'active_tempo_buffs', coalesce(v_char.active_tempo_buffs, '{}'::jsonb)
        ),
        'after', jsonb_build_object(
          'level', v_new_level,
          'exp', v_new_exp,
          'cur', v_new_cur,
          'warehouse_cur', v_new_warehouse_cur,
          'power_score', v_new_power_score,
          'active_companion_id', v_new_active_companion_id,
          'active_tempo_buffs', v_new_active_tempo_buffs
        ),
        'accepted', to_jsonb(v_accepted),
        'rejected', to_jsonb(v_rejected)
      ),
      true
    );
  end if;

  return jsonb_build_object(
    'ok', true,
    'server_time', v_now,
    'accepted', to_jsonb(v_accepted),
    'rejected', to_jsonb(v_rejected),
    'server_state', jsonb_build_object(
      'level', v_new_level,
      'exp', v_new_exp,
      'cur', v_new_cur,
      'warehouse_cur', v_new_warehouse_cur,
      'stat_points', v_new_stat_points,
      'last_map', v_new_last_map,
      'zone_id', v_new_zone_id,
      'last_x', v_new_last_x,
      'last_y', v_new_last_y,
      'hp', v_new_hp,
      'max_hp', v_new_max_hp,
      'power_score', v_new_power_score,
      'alignment', v_new_alignment,
      'unlocked_skills', coalesce(v_char.unlocked_skills, '[]'::jsonb),
      'unlocked_companions', coalesce(v_char.unlocked_companions, '[]'::jsonb),
      'active_companion_id', v_new_active_companion_id,
      'active_tempo_buffs', v_new_active_tempo_buffs,
      'synced_at', v_now
    )
  );
end;
$$;

-- ----------------------------------------------------------------------------
-- 5) api_trade_confirm: affix_id 보존 및 search_path = public, extensions 고정
-- ----------------------------------------------------------------------------
create or replace function public.api_trade_confirm(
  p_session_token text,
  p_trade_id uuid,
  p_expected_version integer default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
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

  perform 1
    from public.character_items ci
   where ci.character_id in (v_init_id, v_part_id)
   order by ci.id asc
     for update;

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
            bound,
            affix_id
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
            false,
            v_src_ci.affix_id
          );
        end if;
      else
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
            bound,
            affix_id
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
            false,
            null
          );
        end if;
      end if;

      v_transferred_items := v_transferred_items || jsonb_build_array(
        jsonb_build_object(
          'from_character_id', v_ti.owner_id,
          'to_character_id', v_receiver_id,
          'item_id', v_ti.item_id,
          'enchant', v_ti.enchant_lv,
          'qty', v_ti.qty,
          'affix_id', v_src_ci.affix_id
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
    'transferred_items', v_transferred_items,
    'server_time', v_now
  );
end;
$$;

-- ----------------------------------------------------------------------------
-- 6) api_learn_skill_tome: 반환 items/warehouse에 affix_id 포함 (감정 옵션 유실 방지)
-- ----------------------------------------------------------------------------
create or replace function public.api_learn_skill_tome(
  p_session_token text,
  p_tome_item_id text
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
  v_char_id uuid;
  v_char public.characters%rowtype;
  v_tome_id text := trim(coalesce(p_tome_item_id, ''));
  v_skill_id text;
  v_req_class text;
  v_req_level integer;
  v_cur_skills jsonb;
  v_next_skills jsonb;
  v_tome_row record;
  v_items jsonb := '[]'::jsonb;
  v_warehouse jsonb := '[]'::jsonb;
begin
  if v_token = '' then
    return jsonb_build_object('ok', false, 'code', 'INVALID_SESSION', 'error', '세션이 만료되었거나 유효하지 않습니다.');
  end if;

  case v_tome_id
    when 'tome_ironwall_roar' then
      v_skill_id := 'ironwall_roar';
      v_req_class := 'knight';
      v_req_level := 32;
    when 'tome_spirit_pierce_arrow' then
      v_skill_id := 'spirit_pierce_arrow';
      v_req_class := 'elf';
      v_req_level := 32;
    when 'tome_holy_light_judgment' then
      v_skill_id := 'holy_light_judgment';
      v_req_class := 'wizard';
      v_req_level := 34;
    when 'tome_abyss_fang' then
      v_skill_id := 'abyss_fang';
      v_req_class := 'dark';
      v_req_level := 32;
    else
      return jsonb_build_object('ok', false, 'code', 'INVALID_TOME', 'error', '유효하지 않은 비전 각인서입니다.');
  end case;

  v_token_hash := encode(extensions.digest(convert_to(v_token, 'UTF8'), 'sha256'), 'hex');

  select s.character_id
    into v_char_id
    from public.sessions s
   where s.token_hash = v_token_hash
     and s.expires_at > v_now
   limit 1;

  if v_char_id is null then
    return jsonb_build_object('ok', false, 'code', 'INVALID_SESSION', 'error', '세션이 만료되었거나 유효하지 않습니다.');
  end if;

  select *
    into v_char
    from public.characters c
   where c.id = v_char_id
     and c.deleted_at is null
     for update;

  if not found then
    return jsonb_build_object('ok', false, 'code', 'INVALID_SESSION', 'error', '캐릭터를 찾을 수 없습니다.');
  end if;

  perform 1
    from public.character_items ci
   where ci.character_id = v_char.id
   order by ci.id asc
     for update;

  v_cur_skills := case
    when v_char.unlocked_skills is not null and jsonb_typeof(v_char.unlocked_skills) = 'array'
      then v_char.unlocked_skills
    else '[]'::jsonb
  end;

  if v_cur_skills @> to_jsonb(v_skill_id) then
    return jsonb_build_object(
      'ok', false,
      'code', 'ALREADY_LEARNED',
      'skill_id', v_skill_id,
      'unlocked_skills', v_cur_skills,
      'error', '이미 습득한 상위 스킬입니다.'
    );
  end if;

  if v_char.class_id <> v_req_class then
    return jsonb_build_object(
      'ok', false,
      'code', 'CLASS_MISMATCH',
      'required_class', v_req_class,
      'current_class', v_char.class_id,
      'error', '현재 캐릭터 직업과 일치하지 않는 비전 각인서입니다.'
    );
  end if;

  if v_char.level < v_req_level then
    return jsonb_build_object(
      'ok', false,
      'code', 'LEVEL_TOO_LOW',
      'required_level', v_req_level,
      'current_level', v_char.level,
      'error', format('요구 레벨(Lv.%s)을 달성해야 습득할 수 있습니다.', v_req_level)
    );
  end if;

  select ci.id, ci.qty
    into v_tome_row
    from public.character_items ci
   where ci.character_id = v_char.id
     and ci.equipped = false
     and coalesce(ci.bag_slot, 0) < 100
     and ci.item_id = v_tome_id
     and ci.qty >= 1
   order by ci.bag_slot asc nulls last, ci.id asc
   limit 1;

  if not found then
    return jsonb_build_object(
      'ok', false,
      'code', 'TOME_NOT_OWNED',
      'tome_item_id', v_tome_id,
      'error', '가방에 해당 비전 각인서를 보유하고 있지 않습니다.'
    );
  end if;

  if v_tome_row.qty <= 1 then
    delete from public.character_items where id = v_tome_row.id;
  else
    update public.character_items
       set qty = v_tome_row.qty - 1
     where id = v_tome_row.id;
  end if;

  v_next_skills := v_cur_skills || jsonb_build_array(v_skill_id);

  update public.characters
     set unlocked_skills = v_next_skills,
         updated_at = v_now
   where id = v_char.id;

  insert into public.audit_log (rpc_name, actor_character_id, payload, ok)
  values (
    'api_learn_skill_tome',
    v_char.id,
    jsonb_build_object(
      'tome_item_id', v_tome_id,
      'skill_id', v_skill_id,
      'class_id', v_char.class_id,
      'level', v_char.level,
      'unlocked_skills', v_next_skills
    ),
    true
  );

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
               'bound', ci.bound,
               'affix_id', ci.affix_id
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
               'bound', ci.bound,
               'affix_id', ci.affix_id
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

  return jsonb_build_object(
    'ok', true,
    'tome_item_id', v_tome_id,
    'skill_id', v_skill_id,
    'unlocked_skills', v_next_skills,
    'cur', v_char.cur,
    'items', v_items,
    'warehouse', v_warehouse,
    'server_time', v_now
  );
end;
$$;

-- ----------------------------------------------------------------------------
-- 7) api_unlock_companion: 반환 items/warehouse에 affix_id 포함 (감정 옵션 유실 방지)
-- ----------------------------------------------------------------------------
create or replace function public.api_unlock_companion(
  p_session_token text,
  p_contract_item_id text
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
  v_char_id uuid;
  v_char public.characters%rowtype;
  v_contract_id text := trim(coalesce(p_contract_item_id, ''));
  v_companion_id text;
  v_cur_companions jsonb;
  v_next_companions jsonb;
  v_next_active_companion text;
  v_contract_row record;
  v_items jsonb := '[]'::jsonb;
  v_warehouse jsonb := '[]'::jsonb;
begin
  if v_token = '' then
    return jsonb_build_object(
      'ok', false,
      'code', 'INVALID_SESSION',
      'error', '세션이 만료되었거나 유효하지 않습니다.'
    );
  end if;

  case v_contract_id
    when 'contract_ash_wolf' then
      v_companion_id := 'ash_wolf_familiar';
    when 'contract_bone_sentinel' then
      v_companion_id := 'abyss_bone_sentinel';
    when 'contract_wind_spirit' then
      v_companion_id := 'verdant_wind_spirit';
    when 'contract_ember_spirit' then
      v_companion_id := 'hellfire_ember_spirit';
    else
      return jsonb_build_object(
        'ok', false,
        'code', 'INVALID_CONTRACT',
        'error', '유효하지 않은 동행 계약석입니다.'
      );
  end case;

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
      'error', '세션이 만료되었거나 유효하지 않습니다.'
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
      'error', '캐릭터를 찾을 수 없습니다.'
    );
  end if;

  perform 1
    from public.character_items ci
   where ci.character_id = v_char.id
   order by ci.id asc
     for update;

  v_cur_companions := case
    when v_char.unlocked_companions is not null and jsonb_typeof(v_char.unlocked_companions) = 'array'
      then v_char.unlocked_companions
    else '[]'::jsonb
  end;

  if v_cur_companions @> to_jsonb(v_companion_id) then
    return jsonb_build_object(
      'ok', false,
      'code', 'ALREADY_UNLOCKED',
      'contract_item_id', v_contract_id,
      'companion_id', v_companion_id,
      'unlocked_companions', v_cur_companions,
      'active_companion_id', v_char.active_companion_id,
      'error', '이미 계약이 체결된 동행체입니다. 계약석이 소모되지 않았습니다.'
    );
  end if;

  select ci.id, ci.qty
    into v_contract_row
    from public.character_items ci
   where ci.character_id = v_char.id
     and ci.equipped = false
     and coalesce(ci.bag_slot, 0) < 100
     and ci.item_id = v_contract_id
     and ci.qty >= 1
   order by ci.bag_slot asc nulls last, ci.id asc
   limit 1;

  if not found then
    return jsonb_build_object(
      'ok', false,
      'code', 'CONTRACT_NOT_OWNED',
      'contract_item_id', v_contract_id,
      'companion_id', v_companion_id,
      'error', '가방에 해당 동행 계약석을 보유하고 있지 않습니다.'
    );
  end if;

  if v_contract_row.qty <= 1 then
    delete from public.character_items where id = v_contract_row.id;
  else
    update public.character_items
       set qty = v_contract_row.qty - 1
     where id = v_contract_row.id;
  end if;

  v_next_companions := v_cur_companions || jsonb_build_array(v_companion_id);
  v_next_active_companion := coalesce(v_char.active_companion_id, v_companion_id);

  update public.characters
     set unlocked_companions = v_next_companions,
         active_companion_id = v_next_active_companion,
         updated_at = v_now
   where id = v_char.id;

  insert into public.audit_log (rpc_name, actor_character_id, payload, ok)
  values (
    'api_unlock_companion',
    v_char.id,
    jsonb_build_object(
      'contract_item_id', v_contract_id,
      'companion_id', v_companion_id,
      'unlocked_companions', v_next_companions,
      'active_companion_id', v_next_active_companion
    ),
    true
  );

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
               'bound', ci.bound,
               'affix_id', ci.affix_id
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
               'bound', ci.bound,
               'affix_id', ci.affix_id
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

  return jsonb_build_object(
    'ok', true,
    'contract_item_id', v_contract_id,
    'companion_id', v_companion_id,
    'unlocked_companions', v_next_companions,
    'active_companion_id', v_next_active_companion,
    'cur', v_char.cur,
    'items', v_items,
    'warehouse', v_warehouse,
    'server_time', v_now
  );
end;
$$;

-- ----------------------------------------------------------------------------
-- 8) 실행 권한 명시적 회수 및 부여 + PostgREST 스키마 캐시 리로드
-- ----------------------------------------------------------------------------
revoke all on function public.api_health() from public;
revoke all on function public.api_auth_character(text, text, text) from public;
revoke all on function public.api_get_character(text) from public;
revoke all on function public.api_save_progress(text, jsonb) from public;
revoke all on function public.api_trade_confirm(text, uuid, integer) from public;
revoke all on function public.api_learn_skill_tome(text, text) from public;
revoke all on function public.api_unlock_companion(text, text) from public;

grant execute on function public.api_health() to anon, authenticated;
grant execute on function public.api_auth_character(text, text, text) to anon, authenticated;
grant execute on function public.api_get_character(text) to anon, authenticated;
grant execute on function public.api_save_progress(text, jsonb) to anon, authenticated;
grant execute on function public.api_trade_confirm(text, uuid, integer) to anon, authenticated;
grant execute on function public.api_learn_skill_tome(text, text) to anon, authenticated;
grant execute on function public.api_unlock_companion(text, text) to anon, authenticated;

notify pgrst, 'reload schema';
