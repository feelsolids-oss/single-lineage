-- ============================================================================
-- 20261229093000_phase_c5_alignment_bounty_atonement.sql
-- 발트라 연대기 Phase C5: 5단계 성향(고결한 질서 / 질서 / 중립 / 혼돈 / 심연의 혼돈) 실효 보정,
-- 도라 상점 혼돈 할증(1.20x / 1.35x), 어뷰징 방지형 무인플레이션 혼돈 현상금(80% 지급 / 20% 소각,
-- 10분 반복 처치 차단), 속삭임 섬 성소 속죄(api_atone_alignment) 서버 권위 RPC 통합
-- - 재실행 가능한 100% 멱등(Idempotent) SQL (2회 연속 실행 시 오류 0건)
-- - 발트라 전용 19개 물리 테이블 고정(코어 16 + 보조 3, 신규 테이블 증설 0건, 공개 RPC 47종)
-- - 모든 SECURITY DEFINER 함수는 SET search_path = public, extensions 고정
-- - 최신 C1-B / C2 / C3 / C4 카탈로그(이동 주문서, holy_water, 제작 재료, tome_*, unlocked_skills,
--   bound_abyss_crystal) 100% 보존
-- - GOWON 공유 프로젝트 내 타 앱 보호 테이블(8종)은 절대 건드리지 않음:
--   gowon_accounts, gowon_rankings, gowon_lounge_chats, gowon_monthly_entries,
--   gowon_monthly_claims, gowon_attendance_claims, user_coupons, eosa_players
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1) PvP 10분 반복 처치 조회용 부분 인덱스 멱등 보강 (기존 audit_log 테이블 활용, 신규 테이블 0건)
-- ----------------------------------------------------------------------------
create index if not exists idx_audit_log_pvp_actor_created_at
  on public.audit_log (actor_character_id, created_at desc)
  where rpc_name = 'api_pvp_attack' and ok = true;

-- ----------------------------------------------------------------------------
-- 2) 5단계 성향 판정 내부 순수 보조 함수 (클라이언트 직접 호출 비공개)
-- ----------------------------------------------------------------------------
create or replace function public.get_alignment_grade5(p_score integer)
returns text
language sql
immutable
set search_path = public, extensions
as $$
  select case
    when least(1000, greatest(0, coalesce(p_score, 500))) <= 149 then 'deep_chaos'
    when least(1000, greatest(0, coalesce(p_score, 500))) <= 299 then 'chaos'
    when least(1000, greatest(0, coalesce(p_score, 500))) <  700 then 'neutral'
    when least(1000, greatest(0, coalesce(p_score, 500))) <= 849 then 'order'
    else 'deep_order'
  end;
$$;

revoke all on function public.get_alignment_grade5(integer) from public, anon, authenticated;

create or replace function public.get_alignment_grade_label(p_score integer)
returns text
language sql
immutable
set search_path = public, extensions
as $$
  select case public.get_alignment_grade5(p_score)
    when 'deep_chaos' then '심연의 혼돈'
    when 'chaos'      then '혼돈'
    when 'neutral'    then '중립'
    when 'order'      then '질서'
    else                   '고결한 질서'
  end;
$$;

revoke all on function public.get_alignment_grade_label(integer) from public, anon, authenticated;

-- ----------------------------------------------------------------------------
-- 3) api_health: Phase C5 스키마 버전 및 5단계 성향·현상금·속죄 메타 노출 (C1~C4 메타 보존)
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
    'schema_version', '20261229093000_phase_c5_alignment_bounty_atonement',
    'max_players', 20,
    'active_session_ttl_sec', 90,
    'heartbeat_interval_sec', 25,
    'shop_max_bulk_qty', 999,
    'craft_max_qty', 99,
    'max_enhance', 30,
    'max_level', 60,
    'enhance_catalyst_enabled', true,
    'enhance_catalyst_from', 7,
    'enhance_catalyst_item_id', 'bound_abyss_crystal',
    'alignment_grades', 5,
    'atonement_neutral_cap', 300,
    'chaos_bounty_tax_bps', 2000,
    'party_exp_bonus_pct', jsonb_build_object('1', 100, '2', 130, '3', 155, '4', 180)
  );
end;
$$;

-- ----------------------------------------------------------------------------
-- 4) api_alignment_get & api_alignment_recover: 5단계 등급(grade/grade_label) 반환 및
--    레벨 비례 몬스터 처치 자연 회복 수식(alignment.js 와 1:1) 정합화
--    (api_social_snapshot 은 내부에서 api_alignment_get 을 호출하므로 자동 반영됨)
-- ----------------------------------------------------------------------------
create or replace function public.api_alignment_get(
  p_session_token text,
  p_target_character_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_token text := trim(coalesce(p_session_token, ''));
  v_token_hash text;
  v_caller record;
  v_target_id uuid;
  v_align public.alignments%rowtype;
  v_score integer := 500;
begin
  if v_token = '' then
    return jsonb_build_object('ok', false, 'code', 'INVALID_SESSION', 'error', 'INVALID_SESSION');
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

  v_target_id := coalesce(p_target_character_id, v_caller.id);

  if v_target_id <> v_caller.id then
    if not exists (
      select 1
        from public.characters tc
       where tc.id = v_target_id
         and tc.room_code = v_caller.room_code
         and tc.deleted_at is null
    ) then
      return jsonb_build_object('ok', false, 'code', 'TARGET_NOT_FOUND', 'error', 'TARGET_NOT_FOUND');
    end if;
  end if;

  insert into public.alignments (character_id, value, alignment_score, pk_count, lawful_kills)
  values (v_target_id, 500, 500, 0, 0)
  on conflict (character_id) do nothing;

  select *
    into v_align
    from public.alignments a
   where a.character_id = v_target_id
   limit 1;

  v_score := least(1000, greatest(0, coalesce(v_align.alignment_score, v_align.value, 500)));

  return jsonb_build_object(
    'ok', true,
    'character_id', v_target_id,
    'alignment_score', v_score,
    'tier', public.get_alignment_tier(v_score),
    'grade', public.get_alignment_grade5(v_score),
    'grade_label', public.get_alignment_grade_label(v_score),
    'pk_count', coalesce(v_align.pk_count, 0),
    'lawful_kills', coalesce(v_align.lawful_kills, 0),
    'last_pvp_at', v_align.last_pvp_at,
    'updated_at', v_align.updated_at
  );
end;
$$;

create or replace function public.api_alignment_recover(
  p_session_token text,
  p_monster_id text,
  p_monster_level integer default 1,
  p_is_boss boolean default false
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
  v_monster_id text := btrim(coalesce(p_monster_id, ''));
  v_mob_lv integer := least(100, greatest(1, coalesce(p_monster_level, 1)));
  v_is_boss boolean := coalesce(p_is_boss, false);
  v_align public.alignments%rowtype;
  v_raw_gain integer := 3;
  v_prev_score integer := 500;
  v_new_score integer := 500;
  v_actual_gain integer := 0;
  v_now timestamptz := now();
begin
  if v_token = '' then
    return jsonb_build_object('ok', false, 'code', 'INVALID_SESSION', 'error', 'INVALID_SESSION');
  end if;

  if v_monster_id = '' or char_length(v_monster_id) > 64 then
    return jsonb_build_object('ok', false, 'code', 'INVALID_MONSTER', 'error', 'INVALID_MONSTER');
  end if;

  v_token_hash := encode(extensions.digest(convert_to(v_token, 'UTF8'), 'sha256'), 'hex');

  select c.id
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

  insert into public.alignments (character_id, value, alignment_score, pk_count, lawful_kills)
  values (v_caller_id, 500, 500, 0, 0)
  on conflict (character_id) do nothing;

  select *
    into v_align
    from public.alignments a
   where a.character_id = v_caller_id
     for update;

  if v_is_boss then
    v_raw_gain := least(36, 14 + (v_mob_lv / 2));
  else
    v_raw_gain := least(18, greatest(3, 2 + (v_mob_lv / 3)));
  end if;

  v_prev_score := least(1000, greatest(0, coalesce(v_align.alignment_score, v_align.value, 500)));
  v_new_score := least(1000, greatest(0, v_prev_score + v_raw_gain));
  v_actual_gain := v_new_score - v_prev_score;

  update public.alignments
     set alignment_score = v_new_score,
         value = v_new_score,
         updated_at = v_now
   where character_id = v_caller_id;

  return jsonb_build_object(
    'ok', true,
    'character_id', v_caller_id,
    'monster_id', v_monster_id,
    'monster_level', v_mob_lv,
    'is_boss', v_is_boss,
    'previous_score', v_prev_score,
    'raw_gain', v_raw_gain,
    'gain', v_actual_gain,
    'alignment_score', v_new_score,
    'tier', public.get_alignment_tier(v_new_score),
    'grade', public.get_alignment_grade5(v_new_score),
    'grade_label', public.get_alignment_grade_label(v_new_score),
    'pk_count', v_align.pk_count,
    'lawful_kills', v_align.lawful_kills
  );
end;
$$;

-- ----------------------------------------------------------------------------
-- 5) api_auth_character / api_get_character: Phase C4(unlocked_skills) 보존 + 5단계 성향 포함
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
      'alignment_score', v_align_score,
      'alignment_tier', public.get_alignment_tier(v_align_score),
      'alignment_grade', public.get_alignment_grade5(v_align_score),
      'alignment_label', public.get_alignment_grade_label(v_align_score)
    )
  );
end;
$$;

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
    coalesce(c.unlocked_skills, '[]'::jsonb) as unlocked_skills,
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
      'unlocked_skills', coalesce(v_char.unlocked_skills, '[]'::jsonb),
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
-- 6) api_shop_buy: C2/C3 전체 카탈로그(이동 주문서, holy_water 등 30종) 보존 +
--    구매자 alignments 점수 기반 혼돈(+20%) / 심연의 혼돈(+35%) 할증 단가 검증·차감 통합
--    (클라이언트 shopPurchase.js / alignment.js 정수 반올림 수식과 100% 일치)
-- ----------------------------------------------------------------------------
create or replace function public.api_shop_buy(
  p_token text,
  p_item_id text,
  p_qty integer default 1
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
  v_align public.alignments%rowtype;
  v_align_score integer := 500;
  v_align_grade text := 'neutral';
  v_item_id text := trim(coalesce(p_item_id, ''));
  v_base_unit_price bigint;
  v_surcharge_bps integer := 10000;
  v_surcharge_pct integer := 0;
  v_unit_price bigint;
  v_stackable boolean;
  v_equip_slot text;
  v_max_bulk_qty integer := 999;
  v_max_stack integer := 9999;
  v_max_total_rows integer := 150;
  v_base_total_cost bigint;
  v_total_cost bigint;
  v_surcharge_burned bigint := 0;
  v_total_rows integer := 0;
  v_existing_stack_id bigint := null;
  v_existing_stack_slot smallint := null;
  v_existing_item_qty integer := 0;
  v_next_slot smallint := null;
  v_item_row_id bigint := null;
  v_assigned_slot smallint := null;
  v_new_qty integer := 0;
  v_after_cur bigint := 0;
begin
  -- 1) 세션 검증
  if v_token = '' then
    return jsonb_build_object(
      'ok', false,
      'code', 'INVALID_SESSION',
      'error', 'Invalid or expired session token'
    );
  end if;

  v_token_hash := encode(extensions.digest(convert_to(v_token, 'UTF8'), 'sha256'), 'hex');

  select s.character_id
    into v_char_id
    from public.sessions s
    join public.characters c on c.id = s.character_id
   where s.token_hash = v_token_hash
     and s.expires_at > v_now
     and c.deleted_at is null
   limit 1;

  if v_char_id is null then
    return jsonb_build_object(
      'ok', false,
      'code', 'INVALID_SESSION',
      'error', 'Invalid or expired session token'
    );
  end if;

  -- 2) 정수 수량 기본 검증
  if p_qty is null or p_qty < 1 then
    return jsonb_build_object(
      'ok', false,
      'code', 'INVALID_QTY',
      'error', 'Quantity must be an integer >= 1'
    );
  end if;

  -- 3) 서버 권위 상점 카탈로그 조회 (data/items.json SHOP_CATALOG 30종 1:1 동기화)
  select sc.unit_price, sc.stackable, sc.equip_slot
    into v_base_unit_price, v_stackable, v_equip_slot
    from (
      values
        -- 중첩 가능 소모품 (12종: 이동 주문서 2종 및 정화의 성수 포함)
        ('red_potion',            45::bigint,    true,  null::text),
        ('conc_potion',           140::bigint,   true,  null::text),
        ('teleport_scroll',       105::bigint,   true,  null::text),
        ('return_scroll',         145::bigint,   true,  null::text),
        ('whisper_return_scroll', 150::bigint,   true,  null::text),
        ('random_leap_scroll',    115::bigint,   true,  null::text),
        ('weapon_scroll',         2600::bigint,  true,  null::text),
        ('armor_scroll',          2000::bigint,  true,  null::text),
        ('haste_potion',          320::bigint,   true,  null::text),
        ('holy_water',            260::bigint,   true,  null::text),
        ('blessed_scroll',        13500::bigint, true,  null::text),
        ('poly_scroll',           540::bigint,   true,  null::text),
        -- 비중첩 장비 (18종)
        ('wp_knight_1',           650::bigint,   false, 'weapon'::text),
        ('wp_elf_1',              650::bigint,   false, 'weapon'::text),
        ('wp_wiz_1',              650::bigint,   false, 'weapon'::text),
        ('wp_dark_1',             650::bigint,   false, 'weapon'::text),
        ('wp_knight_2',           5000::bigint,  false, 'weapon'::text),
        ('wp_elf_2',              5000::bigint,  false, 'weapon'::text),
        ('wp_wiz_2',              5000::bigint,  false, 'weapon'::text),
        ('wp_dark_2',             5000::bigint,  false, 'weapon'::text),
        ('ar_helm_1',             420::bigint,   false, 'helm'::text),
        ('helm_warden',           3600::bigint,  false, 'helm'::text),
        ('ar_chain_1',            700::bigint,   false, 'armor'::text),
        ('ar_tunic_1',            700::bigint,   false, 'armor'::text),
        ('ar_robe_1',             700::bigint,   false, 'armor'::text),
        ('ar_leather_1',          700::bigint,   false, 'armor'::text),
        ('armor_warden',          4600::bigint,  false, 'armor'::text),
        ('ar_shield_1',           500::bigint,   false, 'sub'::text),
        ('ar_cloak_1',            500::bigint,   false, 'sub'::text),
        ('cloak_ward',            3400::bigint,  false, 'sub'::text)
    ) as sc(item_id, unit_price, stackable, equip_slot)
   where sc.item_id = v_item_id;

  if not found then
    return jsonb_build_object(
      'ok', false,
      'code', 'ITEM_NOT_IN_SHOP',
      'item_id', v_item_id,
      'error', 'Item is not available in the shop'
    );
  end if;

  -- 4) 아이템 유형별 수량 상한 검증
  if not v_stackable and p_qty > 1 then
    return jsonb_build_object(
      'ok', false,
      'code', 'NON_STACKABLE_QTY_LIMIT',
      'item_id', v_item_id,
      'max_qty', 1,
      'error', 'Non-stackable equipment can only be purchased 1 at a time'
    );
  end if;

  if v_stackable and p_qty > v_max_bulk_qty then
    return jsonb_build_object(
      'ok', false,
      'code', 'QTY_LIMIT_EXCEEDED',
      'item_id', v_item_id,
      'max_qty', v_max_bulk_qty,
      'error', 'Maximum bulk purchase quantity is 999 per transaction'
    );
  end if;

  -- 5) 교착 방지 잠금 순서 준수: characters -> alignments -> character_items
  select *
    into v_char
    from public.characters
   where id = v_char_id
     and deleted_at is null
   for update;

  if not found then
    return jsonb_build_object(
      'ok', false,
      'code', 'CHARACTER_NOT_FOUND',
      'error', 'Character not found'
    );
  end if;

  insert into public.alignments (character_id, value, alignment_score, pk_count, lawful_kills)
  values (v_char.id, 500, 500, 0, 0)
  on conflict (character_id) do nothing;

  select *
    into v_align
    from public.alignments a
   where a.character_id = v_char.id
     for update;

  v_align_score := least(1000, greatest(0, coalesce(v_align.alignment_score, v_align.value, 500)));
  v_align_grade := public.get_alignment_grade5(v_align_score);

  if v_align_grade = 'deep_chaos' then
    v_surcharge_bps := 13500;
    v_surcharge_pct := 35;
  elsif v_align_grade = 'chaos' then
    v_surcharge_bps := 12000;
    v_surcharge_pct := 20;
  else
    v_surcharge_bps := 10000;
    v_surcharge_pct := 0;
  end if;

  if v_surcharge_bps = 10000 then
    v_unit_price := v_base_unit_price;
  else
    v_unit_price := (v_base_unit_price * v_surcharge_bps::bigint + 5000::bigint) / 10000::bigint;
  end if;

  perform 1
    from public.character_items ci
   where ci.character_id = v_char.id
   for update;

  -- 6) 할증 반영 총액 계산 및 보유 크로니아 검증
  v_base_total_cost := v_base_unit_price * p_qty::bigint;
  v_total_cost := v_unit_price * p_qty::bigint;
  v_surcharge_burned := greatest(0::bigint, v_total_cost - v_base_total_cost);

  if v_total_cost <= 0 or v_char.cur < v_total_cost then
    return jsonb_build_object(
      'ok', false,
      'code', 'INSUFFICIENT_CUR',
      'cur', v_char.cur,
      'required_cur', v_total_cost,
      'base_unit_price', v_base_unit_price,
      'unit_price', v_unit_price,
      'surcharge_pct', v_surcharge_pct,
      'alignment_grade', v_align_grade,
      'qty', p_qty,
      'error', 'Insufficient currency for shop purchase'
    );
  end if;

  select count(*)::int
    into v_total_rows
    from public.character_items ci
   where ci.character_id = v_char.id;

  -- 7) 인벤토리 슬롯 / 스택 한도 검증 및 지급
  if v_stackable then
    select coalesce(sum(ci.qty), 0)::int
      into v_existing_item_qty
      from public.character_items ci
     where ci.character_id = v_char.id
       and ci.equipped = false
       and ci.equip_slot is null
       and ci.enhance = 0
       and ci.bound = false
       and coalesce(ci.bag_slot, 0) between 0 and 49
       and ci.item_id = v_item_id;

    if (v_existing_item_qty::bigint + p_qty::bigint) > v_max_stack::bigint then
      return jsonb_build_object(
        'ok', false,
        'code', 'STACK_LIMIT_EXCEEDED',
        'item_id', v_item_id,
        'current_qty', v_existing_item_qty,
        'max_stack', v_max_stack,
        'remaining_capacity', greatest(0, v_max_stack - v_existing_item_qty),
        'error', 'Item stack capacity exceeded'
      );
    end if;

    select ci.id, ci.bag_slot
      into v_existing_stack_id, v_existing_stack_slot
      from public.character_items ci
     where ci.character_id = v_char.id
       and ci.equipped = false
       and ci.equip_slot is null
       and ci.enhance = 0
       and ci.bound = false
       and coalesce(ci.bag_slot, 0) between 0 and 49
       and ci.item_id = v_item_id
     order by ci.bag_slot asc nulls last, ci.id asc
     limit 1;

    if v_existing_stack_id is not null then
      update public.character_items
         set qty = qty + p_qty
       where id = v_existing_stack_id
       returning id, bag_slot, qty
         into v_item_row_id, v_assigned_slot, v_new_qty;
    else
      if v_total_rows >= v_max_total_rows then
        return jsonb_build_object(
          'ok', false,
          'code', 'INVENTORY_FULL',
          'error', 'Inventory row limit reached'
        );
      end if;

      select s::smallint
        into v_next_slot
        from generate_series(0, 49) as s
       where not exists (
               select 1
                 from public.character_items ci
                where ci.character_id = v_char.id
                  and ci.equipped = false
                  and ci.bag_slot = s::smallint
             )
       order by s asc
       limit 1;

      if v_next_slot is null then
        return jsonb_build_object(
          'ok', false,
          'code', 'INVENTORY_FULL',
          'error', 'No free consumable bag slot available'
        );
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
        v_char.id,
        v_item_id,
        0,
        p_qty,
        v_next_slot,
        null,
        false,
        100,
        false
      )
      returning id, bag_slot, qty
        into v_item_row_id, v_assigned_slot, v_new_qty;
    end if;
  else
    if v_total_rows >= v_max_total_rows then
      return jsonb_build_object(
        'ok', false,
        'code', 'INVENTORY_FULL',
        'error', 'Inventory row limit reached'
      );
    end if;

    select s::smallint
      into v_next_slot
      from generate_series(50, 99) as s
     where not exists (
             select 1
               from public.character_items ci
              where ci.character_id = v_char.id
                and ci.equipped = false
                and ci.bag_slot = s::smallint
           )
     order by s asc
     limit 1;

    if v_next_slot is null then
      return jsonb_build_object(
        'ok', false,
        'code', 'INVENTORY_FULL',
        'error', 'No free equipment bag slot available'
      );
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
      v_char.id,
      v_item_id,
      0,
      1,
      v_next_slot,
      v_equip_slot,
      false,
      100,
      false
    )
    returning id, bag_slot, qty
      into v_item_row_id, v_assigned_slot, v_new_qty;
  end if;

  -- 8) 보유 크로니아 원자 차감 (할증분 영구 소각 포함)
  update public.characters
     set cur = cur - v_total_cost,
         updated_at = v_now
   where id = v_char.id
   returning cur
     into v_after_cur;

  -- 9) 감사 로그 기록
  insert into public.audit_log (rpc_name, actor_character_id, payload, ok)
  values (
    'api_shop_buy',
    v_char.id,
    jsonb_build_object(
      'item_id', v_item_id,
      'qty', p_qty,
      'base_unit_price', v_base_unit_price,
      'unit_price', v_unit_price,
      'surcharge_bps', v_surcharge_bps,
      'surcharge_pct', v_surcharge_pct,
      'surcharge_burned', v_surcharge_burned,
      'alignment_score', v_align_score,
      'alignment_grade', v_align_grade,
      'total_cost', v_total_cost,
      'before_cur', v_char.cur,
      'after_cur', v_after_cur,
      'stackable', v_stackable,
      'item_row_id', v_item_row_id,
      'bag_slot', v_assigned_slot
    ),
    true
  );

  return jsonb_build_object(
    'ok', true,
    'item_id', v_item_id,
    'qty', p_qty,
    'base_unit_price', v_base_unit_price,
    'unit_price', v_unit_price,
    'surcharge_bps', v_surcharge_bps,
    'surcharge_pct', v_surcharge_pct,
    'surcharge_burned', v_surcharge_burned,
    'alignment_score', v_align_score,
    'alignment_grade', v_align_grade,
    'total_cost', v_total_cost,
    'before_cur', v_char.cur,
    'cur', v_after_cur,
    'stackable', v_stackable,
    'item_row_id', v_item_row_id,
    'bag_slot', v_assigned_slot,
    'new_qty', v_new_qty,
    'max_stack', case when v_stackable then v_max_stack else 1 end
  );
end;
$$;

-- ----------------------------------------------------------------------------
-- 7) api_pvp_attack: 교착 방지 행 잠금(characters id ASC -> alignments character_id ASC),
--    혼돈 대인 피해 보정(+6% / +10%), 5단계 Lv.11+ 사망 경험치 페널티(2.0%~8.0%, 장비 증발/드롭 없음),
--    동일 공격자-피격자 10분 이내 반복 처치 보상 차단, 무인플레이션 혼돈 현상금(80% 지급 + 20% 세금 소각)
-- ----------------------------------------------------------------------------
create or replace function public.api_pvp_attack(
  p_session_token text,
  p_target_character_id uuid,
  p_attacker_zone text default null,
  p_target_zone text default null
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
  v_now timestamptz := now();

  v_attacker public.characters%rowtype;
  v_target public.characters%rowtype;
  v_atk_align public.alignments%rowtype;
  v_tgt_align public.alignments%rowtype;

  v_db_atk_zone text;
  v_db_tgt_zone text;
  v_arg_atk_zone text := nullif(btrim(coalesce(p_attacker_zone, '')), '');
  v_arg_tgt_zone text := nullif(btrim(coalesce(p_target_zone, '')), '');
  v_eff_atk_zone text;
  v_eff_tgt_zone text;

  v_same_party boolean := false;
  v_same_guild boolean := false;

  v_atk_stats record;
  v_tgt_stats record;
  v_mitigation numeric;
  v_pvp_dmg_bps integer := 10000;
  v_damage integer := 1;
  v_before_hp integer := 1;
  v_remain_hp integer := 0;
  v_respawn_hp integer := 1;

  v_attacker_prev_score integer := 500;
  v_attacker_prev_grade text := 'neutral';
  v_victim_score integer := 500;
  v_victim_tier text := 'neutral';
  v_victim_grade text := 'neutral';
  v_killer_new_score integer := 500;
  v_killer_new_tier text := 'neutral';
  v_killer_new_grade text := 'neutral';
  v_raw_delta integer := 0;
  v_is_pk boolean := false;
  v_is_just_execution boolean := false;
  v_repeat_kill boolean := false;
  v_new_pk_count integer := 0;
  v_new_lawful_kills integer := 0;

  v_exp_needed bigint := 110;
  v_exp_loss_bps integer := 0;
  v_raw_exp_loss bigint := 0;
  v_exp_lost bigint := 0;
  v_new_target_exp bigint := 0;

  v_bounty_bps integer := 0;
  v_bounty_cap bigint := 0;
  v_bounty_collected bigint := 0;
  v_bounty_payout bigint := 0;
  v_bounty_tax_burned bigint := 0;
  v_bounty_block_reason text := null;
  v_new_target_cur bigint := 0;
  v_new_attacker_cur bigint := 0;
  v_shackle_sec integer := 0;
  v_shackle_until_ms bigint := 0;
  v_target_prefs jsonb;
  v_loot jsonb := jsonb_build_object('dropped', false, 'kind', 'none');
begin
  if v_token = '' then
    return jsonb_build_object('ok', false, 'code', 'INVALID_SESSION', 'reason', 'INVALID_SESSION', 'error', 'INVALID_SESSION');
  end if;

  if p_target_character_id is null then
    return jsonb_build_object('ok', false, 'code', 'INVALID_TARGET', 'reason', 'INVALID_TARGET', 'error', 'INVALID_TARGET');
  end if;

  v_token_hash := encode(extensions.digest(convert_to(v_token, 'UTF8'), 'sha256'), 'hex');

  select c.id
    into v_caller_id
    from public.sessions s
    join public.characters c on c.id = s.character_id
   where s.token_hash = v_token_hash
     and s.expires_at > v_now
     and c.deleted_at is null
   limit 1;

  if v_caller_id is null then
    return jsonb_build_object('ok', false, 'code', 'INVALID_SESSION', 'reason', 'INVALID_SESSION', 'error', 'INVALID_SESSION');
  end if;

  if v_caller_id = p_target_character_id then
    return jsonb_build_object(
      'ok', false,
      'code', 'SELF_ATTACK_NOT_ALLOWED',
      'reason', 'SELF_ATTACK_NOT_ALLOWED',
      'error', 'SELF_ATTACK_NOT_ALLOWED'
    );
  end if;

  -- 1) 데드락 방지: character_id 오름차순으로 characters 및 alignments FOR UPDATE 선잠금
  perform 1
    from public.characters c
   where c.id in (v_caller_id, p_target_character_id)
     and c.deleted_at is null
   order by c.id asc
     for update;

  select *
    into v_attacker
    from public.characters c
   where c.id = v_caller_id
     and c.deleted_at is null;

  if not found then
    return jsonb_build_object('ok', false, 'code', 'INVALID_SESSION', 'reason', 'INVALID_SESSION', 'error', 'INVALID_SESSION');
  end if;

  select *
    into v_target
    from public.characters c
   where c.id = p_target_character_id
     and c.deleted_at is null;

  if not found or v_target.room_code <> v_attacker.room_code then
    return jsonb_build_object('ok', false, 'code', 'TARGET_NOT_FOUND', 'reason', 'TARGET_NOT_FOUND', 'error', 'TARGET_NOT_FOUND');
  end if;

  insert into public.alignments (character_id, value, alignment_score, pk_count, lawful_kills)
  values
    (v_attacker.id, 500, 500, 0, 0),
    (v_target.id, 500, 500, 0, 0)
  on conflict (character_id) do nothing;

  perform 1
    from public.alignments a
   where a.character_id in (v_attacker.id, v_target.id)
   order by a.character_id asc
     for update;

  select * into v_atk_align from public.alignments a where a.character_id = v_attacker.id;
  select * into v_tgt_align from public.alignments a where a.character_id = v_target.id;

  -- 2) 안전지대 보호
  v_db_atk_zone := coalesce(nullif(btrim(v_attacker.zone_id), ''), nullif(btrim(v_attacker.last_map), ''), 'whisper_isle');
  v_db_tgt_zone := coalesce(nullif(btrim(v_target.zone_id), ''), nullif(btrim(v_target.last_map), ''), 'whisper_isle');

  if public.is_safe_zone_id(v_db_atk_zone)
     or public.is_safe_zone_id(v_db_tgt_zone)
     or (v_arg_atk_zone is not null and public.is_safe_zone_id(v_arg_atk_zone))
     or (v_arg_tgt_zone is not null and public.is_safe_zone_id(v_arg_tgt_zone)) then
    return jsonb_build_object(
      'ok', false,
      'killed', false,
      'code', 'SAFE_ZONE_PROTECTED',
      'reason', 'SAFE_ZONE_PROTECTED',
      'error', 'SAFE_ZONE_PROTECTED',
      'attacker_zone', coalesce(v_arg_atk_zone, v_db_atk_zone),
      'target_zone', v_db_tgt_zone
    );
  end if;

  v_eff_atk_zone := coalesce(v_arg_atk_zone, v_db_atk_zone);
  v_eff_tgt_zone := coalesce(v_arg_tgt_zone, v_db_tgt_zone);

  if lower(v_eff_atk_zone) <> lower(v_eff_tgt_zone) or lower(v_db_atk_zone) <> lower(v_db_tgt_zone) then
    return jsonb_build_object(
      'ok', false,
      'killed', false,
      'code', 'ZONE_MISMATCH',
      'reason', 'ZONE_MISMATCH',
      'error', 'ZONE_MISMATCH',
      'attacker_zone', v_db_atk_zone,
      'target_zone', v_db_tgt_zone
    );
  end if;

  -- 3) PvP 초보자 교전 보호 (Lv <= 5)
  if v_attacker.level <= 5 or v_target.level <= 5 then
    return jsonb_build_object(
      'ok', false,
      'killed', false,
      'code', 'PVP_BEGINNER_PROTECTED',
      'reason', 'PVP_BEGINNER_PROTECTED',
      'error', 'PVP_BEGINNER_PROTECTED',
      'attacker_level', v_attacker.level,
      'target_level', v_target.level
    );
  end if;

  -- 4) 아군 오사 방지 (동일 파티 / 결의단)
  select exists (
           select 1
             from public.party_members pm1
             join public.party_members pm2 on pm2.party_id = pm1.party_id
             join public.parties p on p.id = pm1.party_id
            where pm1.character_id = v_attacker.id
              and pm2.character_id = v_target.id
              and pm1.status = 'joined'
              and pm2.status = 'joined'
              and p.status = 'active'
         )
    into v_same_party;

  select exists (
           select 1
             from public.guild_members gm1
             join public.guild_members gm2 on gm2.guild_id = gm1.guild_id
             join public.guilds g on g.id = gm1.guild_id
            where gm1.character_id = v_attacker.id
              and gm2.character_id = v_target.id
              and gm1.status = 'joined'
              and gm2.status = 'joined'
              and g.status = 'active'
         )
    into v_same_guild;

  if v_same_party or v_same_guild then
    return jsonb_build_object(
      'ok', false,
      'killed', false,
      'code', 'FRIENDLY_FIRE_BLOCKED',
      'reason', 'FRIENDLY_FIRE_BLOCKED',
      'error', 'FRIENDLY_FIRE_BLOCKED',
      'same_party', v_same_party,
      'same_guild', v_same_guild
    );
  end if;

  -- 5) 사망 상태 가드
  if v_target.hp <= 0 then
    return jsonb_build_object(
      'ok', false,
      'killed', false,
      'code', 'TARGET_ALREADY_DEAD',
      'reason', 'TARGET_ALREADY_DEAD',
      'error', 'TARGET_ALREADY_DEAD'
    );
  end if;

  if v_attacker.hp <= 0 then
    return jsonb_build_object(
      'ok', false,
      'killed', false,
      'code', 'ATTACKER_DEAD',
      'reason', 'ATTACKER_DEAD',
      'error', 'ATTACKER_DEAD'
    );
  end if;

  -- 6) 서버 권위 스탯 및 혼돈 대인(PvP) 피해 보정(+6% 혼돈 / +10% 심연의 혼돈, PvE는 1.0x 무영향)
  select * into v_atk_stats from public.calc_character_combat_stats(v_attacker.id);
  select * into v_tgt_stats from public.calc_character_combat_stats(v_target.id);

  v_attacker_prev_score := least(1000, greatest(0, coalesce(v_atk_align.alignment_score, v_atk_align.value, 500)));
  v_attacker_prev_grade := public.get_alignment_grade5(v_attacker_prev_score);
  v_victim_score := least(1000, greatest(0, coalesce(v_tgt_align.alignment_score, v_tgt_align.value, 500)));
  v_victim_tier := public.get_alignment_tier(v_victim_score);
  v_victim_grade := public.get_alignment_grade5(v_victim_score);

  if v_attacker_prev_grade = 'deep_chaos' then
    v_pvp_dmg_bps := 11000;
  elsif v_attacker_prev_grade = 'chaos' then
    v_pvp_dmg_bps := 10600;
  else
    v_pvp_dmg_bps := 10000;
  end if;

  if v_tgt_stats.def >= 0 then
    v_mitigation := 65.0 / (65.0 + v_tgt_stats.def::numeric);
  else
    v_mitigation := 2.0 - (65.0 / (65.0 - v_tgt_stats.def::numeric));
  end if;

  v_damage := greatest(
    1,
    floor(
      greatest(0, v_atk_stats.atk)::numeric
      * v_mitigation
      * 0.70
      * (v_pvp_dmg_bps::numeric / 10000.0)
      + 0.5
    )::int
  );

  v_before_hp := least(v_tgt_stats.max_hp, greatest(1, v_target.hp));
  v_remain_hp := greatest(0, v_before_hp - v_damage);

  -- 7) 비치명타(hp > 0): 피격자 HP 차감만 반영하고 즉시 반환
  if v_remain_hp > 0 then
    update public.characters
       set hp = v_remain_hp,
           max_hp = v_tgt_stats.max_hp,
           client_prefs = jsonb_set(coalesce(client_prefs, '{}'::jsonb), '{hp}', to_jsonb(v_remain_hp), true),
           updated_at = v_now
     where id = v_target.id;

    update public.alignments
       set last_pvp_at = v_now,
           updated_at = v_now
     where character_id in (v_attacker.id, v_target.id);

    return jsonb_build_object(
      'ok', true,
      'killed', false,
      'attacker_id', v_attacker.id,
      'target_id', v_target.id,
      'zone', v_db_tgt_zone,
      'damage', v_damage,
      'pvp_damage_bps', v_pvp_dmg_bps,
      'attacker_atk', v_atk_stats.atk,
      'target_def', v_tgt_stats.def,
      'target_hp_before', v_before_hp,
      'target_hp_after', v_remain_hp,
      'target_max_hp', v_tgt_stats.max_hp,
      'attacker_alignment', v_attacker_prev_score,
      'attacker_tier', public.get_alignment_tier(v_attacker_prev_score),
      'attacker_grade', v_attacker_prev_grade,
      'target_alignment', v_victim_score,
      'target_tier', v_victim_tier,
      'target_grade', v_victim_grade,
      'loot', null
    );
  end if;

  -- 8) 치명타(hp <= 0): 최근 10분 동일 공격자-피격자 반복 처치 확인 + 성향·현상금·성소 속박 원자 정산
  select exists (
    select 1
      from public.audit_log al
     where al.rpc_name = 'api_pvp_attack'
       and al.ok = true
       and al.actor_character_id = v_attacker.id
       and al.created_at >= (v_now - interval '10 minutes')
       and coalesce(al.payload ->> 'killed', 'false') = 'true'
       and coalesce(al.payload ->> 'target_character_id', '') = v_target.id::text
  ) into v_repeat_kill;

  if v_victim_grade = 'deep_order' then
    v_raw_delta := -320;
    v_is_pk := true;
    v_is_just_execution := false;
  elsif v_victim_grade = 'order' then
    v_raw_delta := -300;
    v_is_pk := true;
    v_is_just_execution := false;
  elsif v_victim_grade = 'neutral' then
    v_raw_delta := -250;
    v_is_pk := true;
    v_is_just_execution := false;
  elsif v_victim_grade = 'deep_chaos' then
    v_is_pk := false;
    v_is_just_execution := true;
    v_raw_delta := case when v_repeat_kill then 0 else 65 end;
  else
    v_is_pk := false;
    v_is_just_execution := true;
    v_raw_delta := case when v_repeat_kill then 0 else 50 end;
  end if;

  v_killer_new_score := least(1000, greatest(0, v_attacker_prev_score + v_raw_delta));
  v_killer_new_tier := public.get_alignment_tier(v_killer_new_score);
  v_killer_new_grade := public.get_alignment_grade5(v_killer_new_score);
  v_new_pk_count := coalesce(v_atk_align.pk_count, 0) + (case when v_is_pk then 1 else 0 end);
  v_new_lawful_kills := coalesce(v_atk_align.lawful_kills, 0)
    + (case when v_is_just_execution and not v_repeat_kill then 1 else 0 end);

  update public.alignments
     set alignment_score = v_killer_new_score,
         value = v_killer_new_score,
         pk_count = v_new_pk_count,
         lawful_kills = v_new_lawful_kills,
         last_pvp_at = v_now,
         updated_at = v_now
   where character_id = v_attacker.id;

  update public.alignments
     set last_pvp_at = v_now,
         updated_at = v_now
   where character_id = v_target.id;

  -- 9) 5단계 성향 기반 사망 경험치 페널티 (Lv.1~10 초보자 보호 0%, Lv.60 만렙 0, 레벨 다운 및 장비 드롭 없음)
  if v_target.level >= 60 then
    v_new_target_exp := 0;
    v_exp_lost := 0;
  elsif v_target.level <= 10 or v_target.exp <= 0 then
    v_new_target_exp := greatest(0::bigint, v_target.exp);
    v_exp_lost := 0;
  else
    v_exp_needed := public.calc_level_exp_needed(v_target.level::int);
    v_exp_loss_bps := case v_victim_grade
      when 'deep_order' then 200
      when 'order'      then 350
      when 'neutral'    then 500
      when 'chaos'      then 650
      else                   800
    end;
    v_raw_exp_loss := (v_exp_needed * v_exp_loss_bps::bigint) / 10000::bigint;
    v_exp_lost := least(greatest(0::bigint, v_target.exp), greatest(0::bigint, v_raw_exp_loss));
    v_new_target_exp := greatest(0::bigint, v_target.exp - v_exp_lost);
  end if;

  -- 10) 무인플레이션 혼돈 현상금 정산 (computeChaosBountySettlement 수식 1:1)
  v_new_target_cur := v_target.cur;
  v_new_attacker_cur := v_attacker.cur;

  if not v_is_just_execution then
    v_bounty_block_reason := 'NOT_CHAOS_TARGET';
  elsif v_repeat_kill then
    v_bounty_block_reason := 'REPEAT_KILL_COOLDOWN';
  elsif v_target.level <= 10 then
    v_bounty_block_reason := 'NEWBIE_PROTECTED';
  elsif v_target.cur <= 0 then
    v_bounty_block_reason := 'ZERO_VICTIM_CUR';
  else
    if v_victim_grade = 'deep_chaos' then
      v_bounty_bps := 500;
      v_bounty_cap := 6000;
    else
      v_bounty_bps := 300;
      v_bounty_cap := 3000;
    end if;

    v_bounty_collected := least(
      v_target.cur,
      v_bounty_cap,
      greatest(0::bigint, (v_target.cur * v_bounty_bps::bigint) / 10000::bigint)
    );

    if v_bounty_collected > 0 then
      v_bounty_payout := (v_bounty_collected * 8000::bigint) / 10000::bigint;
      v_bounty_tax_burned := v_bounty_collected - v_bounty_payout;
      v_new_target_cur := v_target.cur - v_bounty_collected;
      v_new_attacker_cur := v_attacker.cur + v_bounty_payout;

      if v_bounty_payout > 0 then
        update public.characters
           set cur = v_new_attacker_cur,
               updated_at = v_now
         where id = v_attacker.id;
      end if;

      v_loot := jsonb_build_object(
        'dropped', true,
        'kind', 'bounty',
        'cur_amount', v_bounty_payout,
        'collected_cur', v_bounty_collected,
        'tax_burned', v_bounty_tax_burned
      );
    else
      v_bounty_block_reason := 'BELOW_MIN_COLLECTABLE';
    end if;
  end if;

  -- 11) 혼돈 사망 성소 속박(혼돈 15초 / 심연의 혼돈 25초) 및 속삭임 섬 즉시 후송 (장비 증발/드롭 없음)
  v_shackle_sec := case
    when v_victim_grade = 'deep_chaos' then 25
    when v_victim_grade = 'chaos'      then 15
    else 0
  end;

  v_respawn_hp := greatest(1, floor(v_tgt_stats.max_hp::numeric * 0.65)::int);
  v_target_prefs := jsonb_set(
    jsonb_set(
      jsonb_set(coalesce(v_target.client_prefs, '{}'::jsonb), '{hp}', to_jsonb(v_respawn_hp), true),
      '{x}',
      to_jsonb(13.0),
      true
    ),
    '{y}',
    to_jsonb(14.8),
    true
  );

  if v_shackle_sec > 0 then
    v_shackle_until_ms := (floor(extract(epoch from v_now) * 1000)::bigint) + (v_shackle_sec::bigint * 1000::bigint);
    v_target_prefs := jsonb_set(v_target_prefs, '{sanctuaryShackleUntilMs}', to_jsonb(v_shackle_until_ms), true);
  end if;

  update public.characters
     set hp = v_respawn_hp,
         max_hp = v_tgt_stats.max_hp,
         exp = v_new_target_exp,
         cur = v_new_target_cur,
         zone_id = 'whisper_isle',
         last_map = 'whisper_isle',
         last_x = 13,
         last_y = 15,
         client_prefs = v_target_prefs,
         updated_at = v_now
   where id = v_target.id;

  -- 12) 단일 트랜잭션 감사 로그 기록 (10분 반복 처치 어뷰징 판정 원장 겸용)
  insert into public.audit_log (rpc_name, actor_character_id, payload, ok)
  values (
    'api_pvp_attack',
    v_attacker.id,
    jsonb_build_object(
      'target_character_id', v_target.id,
      'zone', v_db_tgt_zone,
      'respawn_zone', 'whisper_isle',
      'damage', v_damage,
      'pvp_damage_bps', v_pvp_dmg_bps,
      'killed', true,
      'is_just_execution', v_is_just_execution,
      'repeat_kill_blocked', v_repeat_kill,
      'killer_alignment_before', v_attacker_prev_score,
      'killer_alignment_after', v_killer_new_score,
      'killer_tier_after', v_killer_new_tier,
      'killer_grade_after', v_killer_new_grade,
      'pk_count', v_new_pk_count,
      'lawful_kills', v_new_lawful_kills,
      'victim_alignment', v_victim_score,
      'victim_tier', v_victim_tier,
      'victim_grade', v_victim_grade,
      'victim_exp_lost', v_exp_lost,
      'bounty_collected', v_bounty_collected,
      'bounty_payout', v_bounty_payout,
      'bounty_tax_burned', v_bounty_tax_burned,
      'bounty_block_reason', v_bounty_block_reason,
      'sanctuary_shackle_sec', v_shackle_sec,
      'loot', v_loot
    ),
    true
  );

  return jsonb_build_object(
    'ok', true,
    'killed', true,
    'is_just_execution', v_is_just_execution,
    'repeat_kill_blocked', v_repeat_kill,
    'attacker_id', v_attacker.id,
    'target_id', v_target.id,
    'zone', v_db_tgt_zone,
    'respawn_zone', 'whisper_isle',
    'damage', v_damage,
    'pvp_damage_bps', v_pvp_dmg_bps,
    'attacker_atk', v_atk_stats.atk,
    'target_def', v_tgt_stats.def,
    'target_hp_before', v_before_hp,
    'target_hp_after', 0,
    'target_respawn_hp', v_respawn_hp,
    'target_max_hp', v_tgt_stats.max_hp,
    'target_exp_lost', v_exp_lost,
    'target_exp_after', v_new_target_exp,
    'attacker_alignment_before', v_attacker_prev_score,
    'attacker_alignment', v_killer_new_score,
    'attacker_alignment_delta', v_killer_new_score - v_attacker_prev_score,
    'attacker_tier', v_killer_new_tier,
    'attacker_grade', v_killer_new_grade,
    'pk_count', v_new_pk_count,
    'lawful_kills', v_new_lawful_kills,
    'target_alignment', v_victim_score,
    'target_tier', v_victim_tier,
    'target_grade', v_victim_grade,
    'bounty_collected', v_bounty_collected,
    'bounty_payout', v_bounty_payout,
    'bounty_tax_burned', v_bounty_tax_burned,
    'bounty_block_reason', v_bounty_block_reason,
    'attacker_cur_after', v_new_attacker_cur,
    'target_cur_after', v_new_target_cur,
    'sanctuary_shackle_sec', v_shackle_sec,
    'loot', v_loot
  );
end;
$$;

-- ----------------------------------------------------------------------------
-- 8) api_atone_alignment: 속삭임 섬 성소 [속죄 기원] 서버 권위 RPC
--    - 속삭임 섬(whisper_isle)에 위치한 혼돈 / 심연의 혼돈(score < 300) 캐릭터만 허용
--    - 크로니아를 기부(영구 소각)하여 최대 중립 진입 경계(300점)까지만 성향 회복
--    - 중립 이상(>= 300)에서는 돈으로 질서 성향 매수 불가(ALREADY_NEUTRAL_OR_ABOVE)
-- ----------------------------------------------------------------------------
create or replace function public.api_atone_alignment(
  p_session_token text,
  p_steps integer default 1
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
  v_align public.alignments%rowtype;
  v_zone text;
  v_prev_score integer := 500;
  v_prev_grade text := 'neutral';
  v_neutral_cap integer := 300;
  v_points_per_step integer := 25;
  v_cronia_per_point bigint := 50;
  v_req_steps integer;
  v_deficit integer;
  v_max_steps integer;
  v_eff_steps integer;
  v_recovered integer;
  v_next_score integer;
  v_next_grade text;
  v_cost bigint;
  v_after_cur bigint;
  v_next_prefs jsonb;
begin
  if v_token = '' then
    return jsonb_build_object(
      'ok', false,
      'code', 'INVALID_SESSION',
      'error', 'Invalid or expired session token'
    );
  end if;

  if p_steps is null or p_steps < 1 then
    return jsonb_build_object(
      'ok', false,
      'code', 'INVALID_STEPS',
      'error', 'Steps must be an integer >= 1'
    );
  end if;

  v_req_steps := least(12, p_steps);
  v_token_hash := encode(extensions.digest(convert_to(v_token, 'UTF8'), 'sha256'), 'hex');

  select s.character_id
    into v_char_id
    from public.sessions s
    join public.characters c on c.id = s.character_id
   where s.token_hash = v_token_hash
     and s.expires_at > v_now
     and c.deleted_at is null
   limit 1;

  if v_char_id is null then
    return jsonb_build_object(
      'ok', false,
      'code', 'INVALID_SESSION',
      'error', 'Invalid or expired session token'
    );
  end if;

  -- 교착 방지 잠금 순서 준수: characters -> alignments
  select *
    into v_char
    from public.characters c
   where c.id = v_char_id
     and c.deleted_at is null
     for update;

  if not found then
    return jsonb_build_object(
      'ok', false,
      'code', 'CHARACTER_NOT_FOUND',
      'error', 'Character not found'
    );
  end if;

  insert into public.alignments (character_id, value, alignment_score, pk_count, lawful_kills)
  values (v_char.id, 500, 500, 0, 0)
  on conflict (character_id) do nothing;

  select *
    into v_align
    from public.alignments a
   where a.character_id = v_char.id
     for update;

  v_zone := lower(btrim(coalesce(nullif(btrim(v_char.zone_id), ''), nullif(btrim(v_char.last_map), ''), 'whisper_isle')));
  if v_zone not in ('whisper_isle', 'village') then
    return jsonb_build_object(
      'ok', false,
      'code', 'NOT_IN_SANCTUARY',
      'zone', v_zone,
      'error', 'Atonement is only allowed in Whisper Isle sanctuary'
    );
  end if;

  v_prev_score := least(1000, greatest(0, coalesce(v_align.alignment_score, v_align.value, 500)));
  v_prev_grade := public.get_alignment_grade5(v_prev_score);

  if v_prev_score >= v_neutral_cap then
    return jsonb_build_object(
      'ok', false,
      'code', 'ALREADY_NEUTRAL_OR_ABOVE',
      'alignment_score', v_prev_score,
      'tier', public.get_alignment_tier(v_prev_score),
      'grade', v_prev_grade,
      'error', 'Neutral or Order alignment cannot purchase further Order points'
    );
  end if;

  v_deficit := v_neutral_cap - v_prev_score;
  v_max_steps := (v_deficit + v_points_per_step - 1) / v_points_per_step;
  v_eff_steps := least(v_req_steps, v_max_steps);
  v_recovered := least(v_deficit, v_eff_steps * v_points_per_step);
  v_next_score := v_prev_score + v_recovered;
  v_next_grade := public.get_alignment_grade5(v_next_score);
  v_cost := v_recovered::bigint * v_cronia_per_point;

  if v_cost <= 0 or v_char.cur < v_cost then
    return jsonb_build_object(
      'ok', false,
      'code', 'INSUFFICIENT_CUR',
      'cur', v_char.cur,
      'required_cur', v_cost,
      'alignment_score', v_prev_score,
      'grade', v_prev_grade,
      'recovered_points', v_recovered,
      'error', 'Insufficient currency for alignment atonement'
    );
  end if;

  v_next_prefs := coalesce(v_char.client_prefs, '{}'::jsonb);
  if v_next_score >= v_neutral_cap then
    v_next_prefs := v_next_prefs - 'sanctuaryShackleUntilMs';
  end if;

  update public.characters
     set cur = cur - v_cost,
         client_prefs = v_next_prefs,
         updated_at = v_now
   where id = v_char.id
   returning cur
     into v_after_cur;

  update public.alignments
     set alignment_score = v_next_score,
         value = v_next_score,
         updated_at = v_now
   where character_id = v_char.id;

  insert into public.audit_log (rpc_name, actor_character_id, payload, ok)
  values (
    'api_atone_alignment',
    v_char.id,
    jsonb_build_object(
      'zone', v_zone,
      'requested_steps', v_req_steps,
      'effective_steps', v_eff_steps,
      'previous_score', v_prev_score,
      'next_score', v_next_score,
      'previous_grade', v_prev_grade,
      'next_grade', v_next_grade,
      'recovered_points', v_recovered,
      'burned_cur', v_cost,
      'before_cur', v_char.cur,
      'after_cur', v_after_cur
    ),
    true
  );

  return jsonb_build_object(
    'ok', true,
    'character_id', v_char.id,
    'requested_steps', v_req_steps,
    'effective_steps', v_eff_steps,
    'previous_score', v_prev_score,
    'alignment_score', v_next_score,
    'recovered_points', v_recovered,
    'burned_cur', v_cost,
    'before_cur', v_char.cur,
    'cur', v_after_cur,
    'tier', public.get_alignment_tier(v_next_score),
    'grade', v_next_grade,
    'grade_label', public.get_alignment_grade_label(v_next_score),
    'clears_chaos', (v_next_score >= v_neutral_cap)
  );
end;
$$;

-- ----------------------------------------------------------------------------
-- 9) 함수 실행 권한 정리 (PUBLIC 회수 -> anon, authenticated 만 허용)
-- ----------------------------------------------------------------------------
revoke all on function public.api_health() from public;
revoke all on function public.api_alignment_get(text, uuid) from public;
revoke all on function public.api_alignment_recover(text, text, integer, boolean) from public;
revoke all on function public.api_auth_character(text, text, text) from public;
revoke all on function public.api_get_character(text) from public;
revoke all on function public.api_shop_buy(text, text, integer) from public;
revoke all on function public.api_pvp_attack(text, uuid, text, text) from public;
revoke all on function public.api_atone_alignment(text, integer) from public;

grant execute on function public.api_health() to anon, authenticated;
grant execute on function public.api_alignment_get(text, uuid) to anon, authenticated;
grant execute on function public.api_alignment_recover(text, text, integer, boolean) to anon, authenticated;
grant execute on function public.api_auth_character(text, text, text) to anon, authenticated;
grant execute on function public.api_get_character(text) to anon, authenticated;
grant execute on function public.api_shop_buy(text, text, integer) to anon, authenticated;
grant execute on function public.api_pvp_attack(text, uuid, text, text) to anon, authenticated;
grant execute on function public.api_atone_alignment(text, integer) to anon, authenticated;

-- ----------------------------------------------------------------------------
-- 10) PostgREST 스키마 캐시 즉시 리로드
-- ----------------------------------------------------------------------------
notify pgrst, 'reload schema';
