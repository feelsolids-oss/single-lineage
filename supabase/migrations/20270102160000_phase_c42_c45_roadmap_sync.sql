-- ============================================================================
-- 20270102160000_phase_c42_c45_roadmap_sync.sql
-- 발트라 연대기 Phase C42~C45 통합 로드맵 멱등 동기화:
--   1) api_create_character: 신규 생성 시 10-슬롯 정규 슬롯('cloak'/'boots') 일치
--   2) sanitize_abyss_rift_progress / api_abyss_rift_complete: 심연의 균열 1~6티어 확장(5~6티어 증설)
--   3) api_health: C39 본문 100% 보존 + C42~C45 메타 플래그 갱신
-- - 재실행 가능한 100% 멱등(Idempotent) SQL (2회 연속 실행 시 오류 0건)
-- - 신규 테이블 추가 0건 (코어 16 / 물리 19 테이블 상한 고정)
-- - 모든 SECURITY DEFINER 함수는 SET search_path = public, extensions 고정
-- - GOWON 공유 프로젝트 내 타 앱 보호 테이블(8종)은 절대 건드리지 않음:
--   gowon_accounts, gowon_rankings, gowon_lounge_chats, gowon_monthly_entries,
--   gowon_monthly_claims, gowon_attendance_claims, user_coupons, eosa_players
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1) RPC: public.api_create_character(text, text, text, text)
--    - 0013 최신 본문 100% 보존 + Phase C13 10-슬롯 정규 슬롯('cloak'/'boots') 일치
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
      (v_char_id, 'ar_cloak_1',  0, 1, 'cloak',  true);
  elsif v_class = 'wizard' then
    insert into public.character_items (character_id, item_id, enhance, qty, equip_slot, equipped)
    values
      (v_char_id, 'wp_wiz_1',    0, 1, 'weapon', true),
      (v_char_id, 'ar_hood_1',   0, 1, 'helm',   true),
      (v_char_id, 'ar_robe_1',   0, 1, 'armor',  true),
      (v_char_id, 'ar_mcloak_1', 0, 1, 'cloak',  true);
  elsif v_class = 'dark' then
    insert into public.character_items (character_id, item_id, enhance, qty, equip_slot, equipped)
    values
      (v_char_id, 'wp_dark_1',    0, 1, 'weapon', true),
      (v_char_id, 'ar_mask_1',    0, 1, 'helm',   true),
      (v_char_id, 'ar_leather_1', 0, 1, 'armor',  true),
      (v_char_id, 'ar_boots_1',   0, 1, 'boots',  true);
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
-- 2) 내부 정규화 보조 함수: public.sanitize_abyss_rift_progress(jsonb) — 1~6티어 확장
-- ----------------------------------------------------------------------------
create or replace function public.sanitize_abyss_rift_progress(p_raw jsonb)
returns jsonb
language plpgsql
immutable
set search_path = public
as $$
declare
  v_src jsonb := case
    when p_raw is not null and jsonb_typeof(p_raw) = 'object' then p_raw
    else '{}'::jsonb
  end;
  v_highest int := 0;
  v_claimed_src jsonb := '[]'::jsonb;
  v_claimed_out jsonb := '[]'::jsonb;
  v_claimed_cnt int := 0;
  v_times_src jsonb := '{}'::jsonb;
  v_times_out jsonb := '{}'::jsonb;
  v_best_highest int := null;
  v_epoch text := null;
  v_weekly_clears int := 0;
  v_total_clears int := 0;
  v_t int;
  v_ms int;
begin
  if v_src ? 'highest_tier' and jsonb_typeof(v_src->'highest_tier') = 'number' then
    v_highest := greatest(0, least(6, floor((v_src->>'highest_tier')::numeric)::int));
  elsif v_src ? 'highestTier' and jsonb_typeof(v_src->'highestTier') = 'number' then
    v_highest := greatest(0, least(6, floor((v_src->>'highestTier')::numeric)::int));
  end if;

  if v_src ? 'claimed_tiers' and jsonb_typeof(v_src->'claimed_tiers') = 'array' then
    v_claimed_src := v_src->'claimed_tiers';
  elsif v_src ? 'claimedTiers' and jsonb_typeof(v_src->'claimedTiers') = 'array' then
    v_claimed_src := v_src->'claimedTiers';
  end if;

  select
    coalesce(jsonb_agg(x order by x), '[]'::jsonb),
    coalesce(max(x), 0),
    count(*)::int
    into v_claimed_out, v_t, v_claimed_cnt
    from (
      select distinct val::int as x
        from jsonb_array_elements_text(v_claimed_src) as t(val)
       where val ~ '^[1-6]$'
    ) sub;

  if v_t > v_highest then
    v_highest := v_t;
  end if;

  if v_src ? 'best_clear_ms' and jsonb_typeof(v_src->'best_clear_ms') = 'object' then
    v_times_src := v_src->'best_clear_ms';
  elsif v_src ? 'bestClearMs' and jsonb_typeof(v_src->'bestClearMs') = 'object' then
    v_times_src := v_src->'bestClearMs';
  end if;

  for v_t in 1..v_highest
  loop
    if v_times_src ? (v_t::text) and jsonb_typeof(v_times_src->(v_t::text)) = 'number' then
      v_ms := floor((v_times_src->>(v_t::text))::numeric)::int;
      if v_ms between 3500 and 600000 then
        v_times_out := jsonb_set(v_times_out, array[v_t::text], to_jsonb(v_ms), true);
      end if;
    end if;
  end loop;

  if v_highest > 0 then
    if v_times_out ? (v_highest::text) then
      v_best_highest := (v_times_out->>(v_highest::text))::int;
    elsif v_src ? 'best_highest_ms' and jsonb_typeof(v_src->'best_highest_ms') = 'number' then
      v_ms := floor((v_src->>'best_highest_ms')::numeric)::int;
      if v_ms between 3500 and 600000 then
        v_best_highest := v_ms;
      end if;
    end if;
  end if;

  v_epoch := nullif(trim(coalesce(v_src->>'weekly_epoch', v_src->>'weeklyEpoch', '')), '');
  if v_epoch is not null and v_epoch !~ '^arr_[0-9]+$' then
    v_epoch := null;
  end if;

  if v_src ? 'weekly_clears' and jsonb_typeof(v_src->'weekly_clears') = 'number' then
    v_weekly_clears := greatest(0, least(99, floor((v_src->>'weekly_clears')::numeric)::int));
  elsif v_src ? 'weeklyClears' and jsonb_typeof(v_src->'weeklyClears') = 'number' then
    v_weekly_clears := greatest(0, least(99, floor((v_src->>'weeklyClears')::numeric)::int));
  end if;

  if v_src ? 'total_clears' and jsonb_typeof(v_src->'total_clears') = 'number' then
    v_total_clears := greatest(v_claimed_cnt, least(999999, floor((v_src->>'total_clears')::numeric)::int));
  elsif v_src ? 'totalClears' and jsonb_typeof(v_src->'totalClears') = 'number' then
    v_total_clears := greatest(v_claimed_cnt, least(999999, floor((v_src->>'totalClears')::numeric)::int));
  else
    v_total_clears := v_claimed_cnt;
  end if;

  return jsonb_build_object(
    'highest_tier', v_highest,
    'claimed_tiers', v_claimed_out,
    'best_clear_ms', v_times_out,
    'best_highest_ms', v_best_highest,
    'weekly_epoch', v_epoch,
    'weekly_clears', v_weekly_clears,
    'total_clears', v_total_clears
  );
exception when others then
  return jsonb_build_object(
    'highest_tier', 0,
    'claimed_tiers', '[]'::jsonb,
    'best_clear_ms', '{}'::jsonb,
    'best_highest_ms', null,
    'weekly_epoch', null,
    'weekly_clears', 0,
    'total_clears', 0
  );
end;
$$;

-- ----------------------------------------------------------------------------
-- 3) RPC: public.api_abyss_rift_complete(text, integer, integer) — 1~6티어 확장
-- ----------------------------------------------------------------------------
create or replace function public.api_abyss_rift_complete(
  p_session_token text,
  p_tier integer,
  p_clear_ms integer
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
  v_is_gm boolean := false;
  v_tier int := coalesce(p_tier, 0);
  v_clear_ms int := coalesce(p_clear_ms, 0);
  v_req_lv int := 45;
  v_time_limit_ms int := 150000;
  v_prog jsonb := '{}'::jsonb;
  v_highest int := 0;
  v_new_highest int := 0;
  v_claimed jsonb := '[]'::jsonb;
  v_new_claimed jsonb := '[]'::jsonb;
  v_best_map jsonb := '{}'::jsonb;
  v_prev_best int := null;
  v_new_best int := null;
  v_is_new_record boolean := false;
  v_best_highest_ms int := null;
  v_week_idx bigint := 0;
  v_epoch_id text := 'arr_0';
  v_weekly_clears int := 0;
  v_next_weekly_clears int := 0;
  v_total_clears int := 0;
  v_party_id uuid := null;
  v_party_count int := 1;
  v_bonus_pct int := 100;
  v_is_first_clear boolean := false;
  v_reward_type text := 'repeat';
  v_base_cur bigint := 0;
  v_reward_cur bigint := 0;
  v_base_items jsonb := '[]'::jsonb;
  v_reward_items jsonb := '[]'::jsonb;
  v_rew record;
  v_scaled_qty int := 1;
  v_is_bound boolean := false;
  v_existing_id bigint := null;
  v_existing_qty int := 0;
  v_next_slot smallint := null;
  v_new_cur bigint := 0;
  v_items jsonb := '[]'::jsonb;
  v_warehouse jsonb := '[]'::jsonb;
  v_notice_msg text := null;
begin
  if v_token = '' then
    return jsonb_build_object('ok', false, 'code', 'INVALID_SESSION', 'error', '세션이 만료되었거나 유효하지 않습니다.');
  end if;

  if v_tier < 1 or v_tier > 6 then
    return jsonb_build_object('ok', false, 'code', 'INVALID_TIER', 'error', '유효하지 않은 심연의 균열 티어(1~6티어)입니다.');
  end if;

  v_req_lv := case v_tier
    when 1 then 45
    when 2 then 52
    when 3 then 57
    else 60
  end;

  v_time_limit_ms := case v_tier
    when 1 then 150000
    when 2 then 165000
    when 3 then 180000
    when 4 then 195000
    when 5 then 210000
    else 225000
  end;

  if v_clear_ms < 3500 or v_clear_ms > v_time_limit_ms + 3000 then
    return jsonb_build_object(
      'ok', false,
      'code', 'INVALID_CLEAR_TIME',
      'error', '유효하지 않은 토벌 기록이거나 제한시간을 초과했습니다.'
    );
  end if;
  v_clear_ms := least(v_clear_ms, v_time_limit_ms);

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
    return jsonb_build_object('ok', false, 'code', 'INVALID_SESSION', 'error', '캐릭터 정보를 찾을 수 없습니다.');
  end if;

  v_is_gm := coalesce(v_char.is_gm, false);

  if v_char.level < v_req_lv then
    return jsonb_build_object(
      'ok', false,
      'code', 'LEVEL_TOO_LOW',
      'required_level', v_req_lv,
      'current_level', v_char.level,
      'error', format('심연의 균열 %s티어는 Lv.%s 이상 영웅부터 토벌 정산할 수 있습니다.', v_tier, v_req_lv)
    );
  end if;

  v_prog := public.sanitize_abyss_rift_progress(v_char.abyss_rift);
  v_highest := coalesce((v_prog->>'highest_tier')::int, 0);

  if v_tier > v_highest + 1 then
    return jsonb_build_object(
      'ok', false,
      'code', 'TIER_LOCKED',
      'highest_tier', v_highest,
      'error', '이전 티어 균열을 먼저 토벌해야 해당 티어 보상을 정산할 수 있습니다.'
    );
  end if;

  if not v_is_gm then
    select p.id
      into v_party_id
      from public.party_members pm
      join public.parties p on p.id = pm.party_id
     where pm.character_id = v_char.id
       and pm.status = 'joined'
       and p.status = 'active'
     limit 1;

    if v_party_id is not null then
      select greatest(1, least(4, count(distinct c2.id)::int))
        into v_party_count
        from public.party_members pm2
        join public.characters c2 on c2.id = pm2.character_id
       where pm2.party_id = v_party_id
         and pm2.status = 'joined'
         and c2.deleted_at is null
         and coalesce(c2.is_gm, false) = false;
    end if;
  end if;

  v_bonus_pct := case v_party_count
    when 2 then 120
    when 3 then 135
    when 4 then 155
    else 100
  end;

  perform 1
    from public.character_items ci
   where ci.character_id = v_char.id
   order by ci.id asc
     for update;

  v_week_idx := floor(extract(epoch from v_now) / 604800)::bigint;
  v_epoch_id := 'arr_' || v_week_idx::text;

  v_claimed := coalesce(v_prog->'claimed_tiers', '[]'::jsonb);
  v_best_map := coalesce(v_prog->'best_clear_ms', '{}'::jsonb);
  v_total_clears := greatest(0, coalesce((v_prog->>'total_clears')::int, 0));

  if coalesce(v_prog->>'weekly_epoch', '') = v_epoch_id then
    v_weekly_clears := greatest(0, least(99, coalesce((v_prog->>'weekly_clears')::int, 0)));
  else
    v_weekly_clears := 0;
  end if;

  v_is_first_clear := not (v_claimed @> to_jsonb(v_tier));

  if v_is_first_clear then
    v_reward_type := 'first_clear';
    v_next_weekly_clears := v_weekly_clears;
    case v_tier
      when 1 then
        v_reward_cur := 120000;
        v_base_items := '[{"item_id":"bound_abyss_crystal","qty":6},{"item_id":"blessed_scroll","qty":2},{"item_id":"star_iron","qty":4}]'::jsonb;
      when 2 then
        v_reward_cur := 200000;
        v_base_items := '[{"item_id":"bound_abyss_crystal","qty":10},{"item_id":"blessed_scroll","qty":3},{"item_id":"abyssal_bone_shard","qty":5},{"item_id":"arcane_leap_scroll","qty":1}]'::jsonb;
      when 3 then
        v_reward_cur := 320000;
        v_base_items := '[{"item_id":"bound_abyss_crystal","qty":15},{"item_id":"arcane_leap_scroll","qty":2},{"item_id":"black_wyrm_scale","qty":6},{"item_id":"blessed_scroll","qty":3}]'::jsonb;
      when 4 then
        v_reward_cur := 500000;
        v_base_items := '[{"item_id":"archwyrm_flame_heart","qty":2},{"item_id":"arcane_leap_scroll","qty":3},{"item_id":"bound_abyss_crystal","qty":22},{"item_id":"black_wyrm_scale","qty":8}]'::jsonb;
      when 5 then
        v_reward_cur := 700000;
        v_base_items := '[{"item_id":"archwyrm_flame_heart","qty":3},{"item_id":"arcane_leap_scroll","qty":4},{"item_id":"bound_abyss_crystal","qty":28},{"item_id":"black_wyrm_scale","qty":12}]'::jsonb;
      else
        v_reward_cur := 1000000;
        v_base_items := '[{"item_id":"archwyrm_flame_heart","qty":4},{"item_id":"arcane_leap_scroll","qty":5},{"item_id":"bound_abyss_crystal","qty":36},{"item_id":"black_wyrm_scale","qty":16}]'::jsonb;
    end case;

    for v_rew in
      select
        (e->>'item_id')::text as item_id,
        greatest(1, coalesce((e->>'qty')::int, 1)) as qty
      from jsonb_array_elements(v_base_items) as e
    loop
      v_reward_items := v_reward_items || jsonb_build_array(
        jsonb_build_object(
          'item_id', v_rew.item_id,
          'qty', v_rew.qty,
          'bound', (v_is_gm or v_rew.item_id = 'bound_abyss_crystal')
        )
      );
    end loop;

    select coalesce(jsonb_agg(x order by x), '[]'::jsonb)
      into v_new_claimed
      from (
        select distinct val::int as x
          from jsonb_array_elements_text(v_claimed || to_jsonb(v_tier)) as t(val)
         where val ~ '^[1-6]$'
      ) sub;

  elsif v_weekly_clears < 3 then
    v_reward_type := 'weekly_full';
    v_next_weekly_clears := v_weekly_clears + 1;
    v_new_claimed := v_claimed;

    case v_tier
      when 1 then
        v_base_cur := 55000;
        v_base_items := '[{"item_id":"bound_abyss_crystal","qty":3},{"item_id":"star_iron","qty":3},{"item_id":"abyssal_bone_shard","qty":2}]'::jsonb;
      when 2 then
        v_base_cur := 85000;
        v_base_items := '[{"item_id":"bound_abyss_crystal","qty":5},{"item_id":"abyssal_bone_shard","qty":4},{"item_id":"star_iron","qty":4}]'::jsonb;
      when 3 then
        v_base_cur := 125000;
        v_base_items := '[{"item_id":"bound_abyss_crystal","qty":7},{"item_id":"black_wyrm_scale","qty":3},{"item_id":"abyssal_bone_shard","qty":5}]'::jsonb;
      when 4 then
        v_base_cur := 180000;
        v_base_items := '[{"item_id":"archwyrm_flame_heart","qty":1},{"item_id":"black_wyrm_scale","qty":4},{"item_id":"bound_abyss_crystal","qty":10}]'::jsonb;
      when 5 then
        v_base_cur := 250000;
        v_base_items := '[{"item_id":"archwyrm_flame_heart","qty":2},{"item_id":"black_wyrm_scale","qty":6},{"item_id":"bound_abyss_crystal","qty":14}]'::jsonb;
      else
        v_base_cur := 340000;
        v_base_items := '[{"item_id":"archwyrm_flame_heart","qty":3},{"item_id":"black_wyrm_scale","qty":8},{"item_id":"bound_abyss_crystal","qty":18}]'::jsonb;
    end case;

    v_reward_cur := floor((v_base_cur::numeric * v_bonus_pct::numeric) / 100.0)::bigint;

    for v_rew in
      select
        (e->>'item_id')::text as item_id,
        greatest(1, coalesce((e->>'qty')::int, 1)) as qty
      from jsonb_array_elements(v_base_items) as e
    loop
      v_scaled_qty := greatest(1, ((v_rew.qty * v_bonus_pct + 50) / 100));
      v_reward_items := v_reward_items || jsonb_build_array(
        jsonb_build_object(
          'item_id', v_rew.item_id,
          'qty', v_scaled_qty,
          'bound', (v_is_gm or v_rew.item_id = 'bound_abyss_crystal')
        )
      );
    end loop;

  else
    v_reward_type := 'repeat';
    v_next_weekly_clears := v_weekly_clears;
    v_new_claimed := v_claimed;
    v_reward_items := '[]'::jsonb;
    v_base_cur := case v_tier
      when 1 then 9000
      when 2 then 14000
      when 3 then 20000
      when 4 then 28000
      when 5 then 38000
      else 52000
    end;
    v_reward_cur := floor((v_base_cur::numeric * v_bonus_pct::numeric) / 100.0)::bigint;
  end if;

  if jsonb_array_length(v_reward_items) > 0 then
    for v_rew in
      select
        (e->>'item_id')::text as item_id,
        greatest(1, coalesce((e->>'qty')::int, 1)) as qty,
        coalesce((e->>'bound')::boolean, false) as is_bound
      from jsonb_array_elements(v_reward_items) as e
    loop
      v_is_bound := (v_is_gm or v_rew.is_bound or v_rew.item_id = 'bound_abyss_crystal');
      v_existing_id := null;

      select ci.id, ci.qty
        into v_existing_id, v_existing_qty
        from public.character_items ci
       where ci.character_id = v_char.id
         and ci.equipped = false
         and ci.equip_slot is null
         and ci.enhance = 0
         and ci.affix_id is null
         and ci.bound = v_is_bound
         and coalesce(ci.bag_slot, 0) between 0 and 49
         and ci.item_id = v_rew.item_id
       order by ci.bag_slot asc nulls last, ci.id asc
       limit 1;

      if v_existing_id is not null then
        update public.character_items
           set qty = least(9999, v_existing_qty + v_rew.qty),
               bound = v_is_bound
         where id = v_existing_id;
      else
        select s::smallint
          into v_next_slot
          from generate_series(0, 49) as s
         where not exists (
                 select 1
                   from public.character_items ci2
                  where ci2.character_id = v_char.id
                    and ci2.equipped = false
                    and ci2.bag_slot = s::smallint
               )
         order by s asc
         limit 1;

        if v_next_slot is null then
          return jsonb_build_object(
            'ok', false,
            'code', 'BAG_FULL',
            'error', '소모품·재료 가방(50칸)에 빈 공간이 없어 심연의 균열 토벌 보상을 수령할 수 없습니다.'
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
          bound,
          affix_id,
          identified,
          random_stats,
          locked
        )
        values (
          v_char.id,
          v_rew.item_id,
          0,
          least(9999, v_rew.qty),
          v_next_slot,
          null,
          false,
          100,
          v_is_bound,
          null,
          true,
          '{}'::jsonb,
          false
        );
      end if;
    end loop;
  end if;

  if v_best_map ? (v_tier::text) and jsonb_typeof(v_best_map->(v_tier::text)) = 'number' then
    v_prev_best := (v_best_map->>(v_tier::text))::int;
  end if;

  if v_prev_best is null or v_clear_ms < v_prev_best then
    v_new_best := v_clear_ms;
    v_is_new_record := true;
    v_best_map := jsonb_set(v_best_map, array[v_tier::text], to_jsonb(v_clear_ms), true);
  else
    v_new_best := v_prev_best;
    v_is_new_record := false;
  end if;

  v_new_highest := greatest(v_highest, v_tier);
  if v_best_map ? (v_new_highest::text) and jsonb_typeof(v_best_map->(v_new_highest::text)) = 'number' then
    v_best_highest_ms := (v_best_map->>(v_new_highest::text))::int;
  else
    v_best_highest_ms := v_clear_ms;
  end if;

  v_total_clears := least(999999, v_total_clears + 1);
  v_prog := jsonb_build_object(
    'highest_tier', v_new_highest,
    'claimed_tiers', v_new_claimed,
    'best_clear_ms', v_best_map,
    'best_highest_ms', v_best_highest_ms,
    'weekly_epoch', v_epoch_id,
    'weekly_clears', v_next_weekly_clears,
    'total_clears', v_total_clears
  );

  v_new_cur := least(999999999::bigint, v_char.cur + v_reward_cur);

  update public.characters
     set cur = v_new_cur,
         abyss_rift = v_prog,
         updated_at = v_now
   where id = v_char.id;

  if v_is_first_clear and v_tier >= 4 and not v_is_gm then
    v_notice_msg := left(
      '🌋 [' || v_char.name || ']님이 심연의 균열 ' || v_tier || '티어를 최초 토벌했습니다!',
      60
    );
    insert into public.notices (room_code, character_id, name_snapshot, tone, message)
    values (v_char.room_code, v_char.id, v_char.name, 'gold', v_notice_msg);
  end if;

  insert into public.audit_log (rpc_name, actor_character_id, payload, ok)
  values (
    'api_abyss_rift_complete',
    v_char.id,
    jsonb_build_object(
      'tier', v_tier,
      'clear_ms', v_clear_ms,
      'party_count', v_party_count,
      'bonus_pct', v_bonus_pct,
      'reward_type', v_reward_type,
      'first_clear', v_is_first_clear,
      'is_new_record', v_is_new_record,
      'reward_cur', v_reward_cur,
      'reward_items', v_reward_items,
      'weekly_epoch', v_epoch_id,
      'weekly_clears', v_next_weekly_clears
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
               'bound', (ci.bound or v_is_gm),
               'affix_id', ci.affix_id,
               'identified', coalesce(ci.identified, true),
               'random_stats', coalesce(ci.random_stats, '{}'::jsonb),
               'locked', coalesce(ci.locked, false)
             )
             order by ci.equipped desc, ci.bag_slot asc nulls first, ci.id asc
           ),
           '[]'::jsonb
         )
    into v_items
    from public.character_items ci
   where ci.character_id = v_char.id
     and not (ci.equipped = false and coalesce(ci.bag_slot, -1) >= 1000);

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
               'bound', (ci.bound or v_is_gm),
               'affix_id', ci.affix_id,
               'identified', coalesce(ci.identified, true),
               'random_stats', coalesce(ci.random_stats, '{}'::jsonb),
               'locked', coalesce(ci.locked, false)
             )
             order by ci.bag_slot asc, ci.id asc
           ),
           '[]'::jsonb
         )
    into v_warehouse
    from public.character_items ci
   where ci.character_id = v_char.id
     and ci.equipped = false
     and coalesce(ci.bag_slot, -1) >= 1000;

  return jsonb_build_object(
    'ok', true,
    'server_time', v_now,
    'tier', v_tier,
    'clear_ms', v_clear_ms,
    'best_ms', v_new_best,
    'party_count', v_party_count,
    'bonus_pct', v_bonus_pct,
    'reward_type', v_reward_type,
    'first_clear', v_is_first_clear,
    'is_new_record', v_is_new_record,
    'reward_cur', v_reward_cur,
    'reward_items', v_reward_items,
    'weekly_epoch', v_epoch_id,
    'weekly_clears', v_next_weekly_clears,
    'weekly_remaining', greatest(0, 3 - v_next_weekly_clears),
    'cur', v_new_cur,
    'abyss_rift', v_prog,
    'items', v_items,
    'warehouse', v_warehouse
  );
end;
$$;

-- ----------------------------------------------------------------------------
-- 4) RPC: public.api_health() — C39 본문 100% 보존 + C42~C45 로드맵 메타 반영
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
    'schema_version', '20270102160000_phase_c42_c45_roadmap_sync',
    'currency_label', '뎅',
    'max_players', 20,
    'active_session_ttl_sec', 90,
    'heartbeat_interval_sec', 25,
    'social_snapshot_readonly', true,
    'single_active_session_enforced', true,
    'trade_stale_save_guard', true,
    'affix_social_transfer_preserved', true,
    'equip_lock_enabled', true,
    'equip_affix_reforge_enabled', true,
    'hero_reforge_cronia_cost', 100000,
    'legend_reforge_cronia_cost', 500000,
    'equip_collection_enabled', true,
    'equip_collection_max_seals', 130,
    'consignment_market_enabled', true,
    'market_max_active_listings', 8,
    'market_base_fee_bps', 500
  ) || jsonb_build_object(
    'market_sanctuary_fee_bps', 300,
    'pin_change_enabled', true,
    'proof_tower_enabled', true,
    'proof_tower_max_stage', 40,
    'proof_tower_deep_enabled', true,
    'proof_tower_deep_min_stage', 21,
    'proof_tower_weekly_affix_seasons', 6,
    'max_save_items', 1150,
    'crafting_max_total_rows', 1150,
    'map_count', 12,
    'equip_slot_count', 10,
    'equip_affixes_enabled', true,
    'equip_affix_count', 8,
    'equip_affix_tier_max', 5,
    'warding_boss_affix_rework_enabled', true,
    'unidentified_hero_gear_enabled', true,
    'identify_scroll_item_id', 'identify_scroll',
    'identify_scroll_shop_only', true,
    'drop_codex_enabled', true,
    'shop_max_bulk_qty', 999,
    'shop_catalog_count', 32,
    'scroll_unification_enabled', true,
    'blessed_scroll_shop_removed', true,
    'holy_water_removed', true,
    'boss_kills_threshold', 500
  ) || jsonb_build_object(
    'craft_max_qty', 99,
    'craft_recipe_count', 23,
    'max_enhance', 30,
    'max_level', 60,
    'enhance_catalyst_enabled', true,
    'enhance_catalyst_from', 7,
    'enhance_catalyst_item_id', 'bound_abyss_crystal',
    'catalyst_gamble_protect_enabled', true,
    'catalyst_gamble_protect_extra_qty', 2,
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
    'tactical_form_count', 7,
    'lv60_base_appearance_aggro_form_id', 'form_heroic_awakening',
    'party_exp_bonus_pct', jsonb_build_object('1', 100, '2', 130, '3', 155, '4', 180),
    'gm_console_enabled', true,
    'gm_strict_economy_isolation', true,
    'equip_bag_slots', 150,
    'equip_bag_overflow_pickup_enabled', true,
    'warehouse_slot_base', 1000,
    'knight_counter_stance_cooldown_sec', 8,
    'save_items_delta_omission_enabled', true,
    'routine_save_audit_suppressed', true,
    'audit_keep_days', 7,
    'ancient_relic_imprint_enabled', true,
    'ancient_relic_count', 4,
    'ancient_relic_max_rank', 10,
    'transcendence_rank_enabled', true,
    'equip_slot_awakening_enabled', true,
    'equip_slot_awakening_max_star', 5
  ) || jsonb_build_object(
    'abyss_rift_raid_enabled', true,
    'abyss_rift_max_tier', 6,
    'abyss_rift_weekly_cap', 3
  ) || jsonb_build_object(
    'world_boss_enabled', true,
    'world_boss_window_sec', 7200,
    'world_boss_boss_count', 4,
    'world_boss_strikes_per_window', 3,
    'world_boss_strike_sec', 120
  ) || jsonb_build_object(
    'sanctuary_siege_enabled', true,
    'sanctuary_siege_min_level', 48,
    'sanctuary_defense_window_sec', 3600,
    'sanctuary_defense_raider_count', 3,
    'sanctuary_defense_strike_sec', 90,
    'sanctuary_defense_strikes_per_window', 2,
    'sanctuary_undercroft_floor_count', 4,
    'sanctuary_undercroft_max_keys', 3
  );
end;
$$;

-- ----------------------------------------------------------------------------
-- 5) 실행 권한 명시적 회수·부여 및 PostgREST 스키마 캐시 리로드
-- ----------------------------------------------------------------------------
revoke all on function public.api_create_character(text, text, text, text) from public;
grant execute on function public.api_create_character(text, text, text, text) to anon, authenticated;

revoke all on function public.sanitize_abyss_rift_progress(jsonb) from public, anon, authenticated;

revoke all on function public.api_abyss_rift_complete(text, integer, integer) from public;
grant execute on function public.api_abyss_rift_complete(text, integer, integer) to anon, authenticated;

revoke all on function public.api_health() from public;
grant execute on function public.api_health() to anon, authenticated;

notify pgrst, 'reload schema';
