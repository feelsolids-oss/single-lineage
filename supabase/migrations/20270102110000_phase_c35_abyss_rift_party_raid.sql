-- ============================================================================
-- 20270102110000_phase_c35_abyss_rift_party_raid.sql
-- 발트라 연대기 Phase C35: 1번 엔드컨텐츠 — 심연의 균열 토벌전 (4인 파티 협동 웨이브 · 보스 레이드)
-- - 재실행 가능한 100% 멱등(Idempotent) SQL (2회 연속 실행 시 오류 0건)
-- - 신규 테이블 추가 0건 (코어 16 / 물리 19 테이블 상한 고정)
-- - public.characters.abyss_rift JSONB 단일 컬럼 멱등 확장
-- - 신규 서버 권위 RPC 2종:
--     1) public.api_abyss_rift_complete(text, integer, integer)
--     2) public.api_abyss_rift_rankings(text, integer)
-- - 기존 RPC 4종 C34 최신 본문 100% 보존 증분 확장:
--     api_get_character, api_save_progress, api_gm_action, api_health
-- - 모든 SECURITY DEFINER 함수는 SET search_path = public, extensions 고정
-- - GOWON 공유 프로젝트 내 타 앱 보호 테이블(8종)은 절대 건드리지 않음:
--   gowon_accounts, gowon_rankings, gowon_lounge_chats, gowon_monthly_entries,
--   gowon_monthly_claims, gowon_attendance_claims, user_coupons, eosa_players
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1) public.characters 에 abyss_rift JSONB 컬럼 멱등 확장
-- ----------------------------------------------------------------------------
alter table public.characters
  add column if not exists abyss_rift jsonb not null default '{}'::jsonb;

comment on column public.characters.abyss_rift is
  'Phase C35: 심연의 균열 토벌전 진행 상태(highest_tier 0..4, claimed_tiers, best_clear_ms, best_highest_ms, weekly_epoch, weekly_clears 0..99, total_clears)';

-- ----------------------------------------------------------------------------
-- 2) 내부 정규화 보조 함수: public.sanitize_abyss_rift_progress(jsonb)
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
    v_highest := greatest(0, least(4, floor((v_src->>'highest_tier')::numeric)::int));
  elsif v_src ? 'highestTier' and jsonb_typeof(v_src->'highestTier') = 'number' then
    v_highest := greatest(0, least(4, floor((v_src->>'highestTier')::numeric)::int));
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
       where val ~ '^[1-4]$'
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
-- 3) 신규 서버 권위 RPC: public.api_abyss_rift_complete(text, integer, integer)
--    - 심연의 균열 1~4티어 토벌 완료 검증, 서버 party_members 권위 인원수(1..4) 산출,
--      최초 토벌 / 주간 3회 풀보상(협동 배율 100/120/135/155%) / 반복 토벌 정산 및 원자 지급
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

  if v_tier < 1 or v_tier > 4 then
    return jsonb_build_object('ok', false, 'code', 'INVALID_TIER', 'error', '유효하지 않은 심연의 균열 티어(1~4티어)입니다.');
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
    else 195000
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

  -- 서버 권위 파티 인원수(1..4) 산출 (운영자 캐릭터는 철저 격리에 따라 항상 1인 처리)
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
      else
        v_reward_cur := 500000;
        v_base_items := '[{"item_id":"archwyrm_flame_heart","qty":2},{"item_id":"arcane_leap_scroll","qty":3},{"item_id":"bound_abyss_crystal","qty":22},{"item_id":"black_wyrm_scale","qty":8}]'::jsonb;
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
         where val ~ '^[1-4]$'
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
      else
        v_base_cur := 180000;
        v_base_items := '[{"item_id":"archwyrm_flame_heart","qty":1},{"item_id":"black_wyrm_scale","qty":4},{"item_id":"bound_abyss_crystal","qty":10}]'::jsonb;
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
      else 28000
    end;
    v_reward_cur := floor((v_base_cur::numeric * v_bonus_pct::numeric) / 100.0)::bigint;
  end if;

  -- 토벌 보급 아이템 가방 적재 (기존 소모품·재료 스택 우선 병합, 없으면 0..49 빈 슬롯 배정)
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

  if v_is_first_clear and v_tier = 4 and not v_is_gm then
    v_notice_msg := left(
      '🌋 [' || v_char.name || ']님이 심연의 균열 4티어 아자르콘을 최초 토벌했습니다!',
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
-- 4) 신규 서버 권위 RPC: public.api_abyss_rift_rankings(text, integer)
--    - 무잠금 읽기 전용: 동일 room_code 일반 유저(is_gm = false) 최고 티어·최단 기록 랭킹(최대 20위)
-- ----------------------------------------------------------------------------
create or replace function public.api_abyss_rift_rankings(
  p_session_token text,
  p_limit integer default 20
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
  v_limit int := least(20, greatest(1, coalesce(p_limit, 20)));
  v_caller record;
  v_week_idx bigint;
  v_epoch_id text;
  v_rem_sec int;
  v_rankings jsonb := '[]'::jsonb;
begin
  if v_token = '' then
    return jsonb_build_object('ok', false, 'code', 'INVALID_SESSION', 'error', '세션이 만료되었거나 유효하지 않습니다.');
  end if;

  v_token_hash := encode(extensions.digest(convert_to(v_token, 'UTF8'), 'sha256'), 'hex');

  select
    c.id,
    c.room_code,
    c.name,
    public.sanitize_abyss_rift_progress(c.abyss_rift) as abyss_rift
  into v_caller
  from public.sessions s
  join public.characters c on c.id = s.character_id
  where s.token_hash = v_token_hash
    and s.expires_at > v_now
    and c.deleted_at is null
  limit 1;

  if not found then
    return jsonb_build_object('ok', false, 'code', 'INVALID_SESSION', 'error', '세션이 만료되었거나 유효하지 않습니다.');
  end if;

  v_week_idx := floor(extract(epoch from v_now) / 604800)::bigint;
  v_epoch_id := 'arr_' || v_week_idx::text;
  v_rem_sec := greatest(0, ceil(((v_week_idx + 1) * 604800) - extract(epoch from v_now))::int);

  select coalesce(
           jsonb_agg(
             jsonb_build_object(
               'character_id', r.id,
               'nickname', r.name,
               'class_id', r.class_id,
               'level', r.level,
               'power_score', r.power_score,
               'highest_tier', r.highest_tier,
               'best_clear_ms', r.best_highest_ms,
               'total_clears', r.total_clears
             )
           ),
           '[]'::jsonb
         )
    into v_rankings
    from (
      select
        b.id,
        b.name,
        b.class_id,
        b.level,
        b.power_score,
        coalesce((b.ar_clean->>'highest_tier')::int, 0) as highest_tier,
        case
          when jsonb_typeof(b.ar_clean->'best_highest_ms') = 'number'
            then (b.ar_clean->>'best_highest_ms')::int
          else null
        end as best_highest_ms,
        coalesce((b.ar_clean->>'total_clears')::int, 0) as total_clears,
        b.updated_at
      from (
        select
          c.id,
          c.name,
          c.class_id,
          c.level,
          c.power_score,
          c.updated_at,
          public.sanitize_abyss_rift_progress(c.abyss_rift) as ar_clean
        from public.characters c
        where c.room_code = v_caller.room_code
          and c.deleted_at is null
          and coalesce(c.is_gm, false) = false
          and greatest(0, least(4, coalesce((c.abyss_rift->>'highest_tier')::int, 0))) > 0
      ) b
      where coalesce((b.ar_clean->>'highest_tier')::int, 0) > 0
      order by
        coalesce((b.ar_clean->>'highest_tier')::int, 0) desc,
        case
          when jsonb_typeof(b.ar_clean->'best_highest_ms') = 'number'
            then (b.ar_clean->>'best_highest_ms')::int
          else null
        end asc nulls last,
        b.power_score desc,
        b.level desc,
        b.updated_at asc
      limit v_limit
    ) r;

  return jsonb_build_object(
    'ok', true,
    'room_code', v_caller.room_code,
    'weekly_epoch', v_epoch_id,
    'week_remaining_sec', v_rem_sec,
    'my_abyss_rift', v_caller.abyss_rift,
    'rankings', v_rankings,
    'server_time', v_now
  );
end;
$$;

-- ----------------------------------------------------------------------------
-- 5) RPC: public.api_get_character(text) — C34 본문 100% 보존 + abyss_rift 필드 추가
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
    coalesce(c.is_gm, false) as is_gm,
    coalesce(c.unlocked_skills, '[]'::jsonb) as unlocked_skills,
    coalesce(c.unlocked_companions, '[]'::jsonb) as unlocked_companions,
    c.active_companion_id,
    coalesce(c.active_tempo_buffs, '{}'::jsonb) as active_tempo_buffs,
    coalesce(c.equip_collection, '[]'::jsonb) as equip_collection,
    coalesce(c.proof_tower, '{}'::jsonb) as proof_tower,
    public.sanitize_ancient_relic(c.ancient_relic) as ancient_relic,
    public.sanitize_abyss_rift_progress(c.abyss_rift) as abyss_rift,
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
               'bound', (ci.bound or v_char.is_gm),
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
               'bound', (ci.bound or v_char.is_gm),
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
      'is_gm', v_char.is_gm,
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
      'equip_collection', coalesce(v_char.equip_collection, '[]'::jsonb),
      'proof_tower', coalesce(v_char.proof_tower, '{}'::jsonb),
      'ancient_relic', v_char.ancient_relic,
      'abyss_rift', v_char.abyss_rift,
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
-- 6) RPC: public.api_save_progress(text, jsonb) — C34 본문 100% 보존 + abyss_rift 보호 및 안전지대 귀환 정규화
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
  v_is_gm boolean := false;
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
  v_forced_safe_town boolean := false;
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
  v_relic_power_bonus int := 0;
  v_cur_ancient_relic jsonb := '{}'::jsonb;
  v_new_ancient_relic jsonb := '{}'::jsonb;
  v_cur_earned_exp bigint := 0;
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
  v_item_identified boolean;
  v_item_random_stats jsonb;
  v_cand_rs jsonb;
  v_existing_rs_counts jsonb := '{}'::jsonb;
  v_rs_rec record;
  v_rs_sig text;
  v_rs_rem int;
  v_is_hero_plus_equip boolean;
  v_item_locked boolean;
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

  v_is_gm := coalesce(v_char.is_gm, false);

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
  v_cur_ancient_relic := public.sanitize_ancient_relic(v_char.ancient_relic);
  v_new_ancient_relic := v_cur_ancient_relic;
  v_cur_earned_exp := coalesce((v_cur_ancient_relic->>'earned_exp')::bigint, 0);

  for v_key in select jsonb_object_keys(p_patch)
  loop
    if v_key not in (
      'level', 'exp', 'cur', 'warehouse_cur',
      'last_map', 'zone_id', 'map_id', 'last_x', 'last_y', 'stat_points',
      'hp', 'max_hp', 'alignment', 'items', 'client_prefs',
      'active_companion_id', 'active_tempo_buffs', 'last_synced_at',
      'relic_earned_exp'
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
        if v_tmp_int between 1 and 60 and (v_is_gm or v_tmp_int >= v_char.level) then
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
           and (v_is_gm or (v_tmp_bigint - v_char.exp) <= 50000000) then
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

  -- Phase C34: Lv.60 만렙 초과 경험치(relic_earned_exp) 단조 비감소 갱신 (spent_exp/relics/slot_awakenings 보호)
  if p_patch ? 'relic_earned_exp' then
    begin
      if jsonb_typeof(p_patch->'relic_earned_exp') = 'number' then
        v_tmp_bigint := round((p_patch->>'relic_earned_exp')::numeric)::bigint;
        if v_tmp_bigint >= 0
           and v_tmp_bigint <= 9999999999
           and (
             v_tmp_bigint <= v_cur_earned_exp
             or (
               v_new_level >= 60
               and (v_is_gm or (v_tmp_bigint - v_cur_earned_exp) <= 50000000)
             )
           ) then
          if v_tmp_bigint > v_cur_earned_exp and v_new_level >= 60 then
            v_new_ancient_relic := jsonb_set(
              v_cur_ancient_relic,
              '{earned_exp}',
              to_jsonb(v_tmp_bigint),
              true
            );
          end if;
          v_accepted := array_append(v_accepted, 'relic_earned_exp');
        else
          v_rejected := array_append(v_rejected, 'relic_earned_exp');
        end if;
      else
        v_rejected := array_append(v_rejected, 'relic_earned_exp');
      end if;
    exception when others then
      v_rejected := array_append(v_rejected, 'relic_earned_exp');
    end;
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
            when 'form_heroic_awakening' then 60
            else 999
          end;
          if not v_is_gm and v_tb_form_req_lv > v_new_level then
            v_tb_form_id := null;
          elsif v_tb_form_req_lv > 60 then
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
               'form_valtra_archon',
               'form_heroic_awakening'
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
    if v_is_gm or ((v_cand_cur + v_cand_wh) - (v_char.cur + v_char.warehouse_cur)) <= 20000000 then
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

  if p_patch ? 'map_id' then
    if jsonb_typeof(p_patch->'map_id') = 'string' then
      v_cand_map := trim(p_patch->>'map_id');
      if v_cand_map in ('abyss_rift', 'proof_tower') then
        v_new_last_map := 'whisper_isle';
        v_new_zone_id := 'whisper_isle';
        v_new_last_x := 13;
        v_new_last_y := 14;
        v_forced_safe_town := true;
        v_accepted := array_append(v_accepted, 'map_id');
      elsif v_cand_map in (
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
        v_accepted := array_append(v_accepted, 'map_id');
      else
        v_rejected := array_append(v_rejected, 'map_id');
      end if;
    else
      v_rejected := array_append(v_rejected, 'map_id');
    end if;
  end if;

  if p_patch ? 'last_map' then
    if jsonb_typeof(p_patch->'last_map') = 'string' then
      v_cand_map := trim(p_patch->>'last_map');
      if v_cand_map in ('abyss_rift', 'proof_tower') then
        v_new_last_map := 'whisper_isle';
        v_new_zone_id := 'whisper_isle';
        v_new_last_x := 13;
        v_new_last_y := 14;
        v_forced_safe_town := true;
        v_accepted := array_append(v_accepted, 'last_map');
      elsif v_cand_map in (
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
      if v_cand_map in ('abyss_rift', 'proof_tower') then
        v_new_zone_id := 'whisper_isle';
        v_new_last_map := 'whisper_isle';
        v_new_last_x := 13;
        v_new_last_y := 14;
        v_forced_safe_town := true;
        v_accepted := array_append(v_accepted, 'zone_id');
      elsif v_cand_map in (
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
          if not v_forced_safe_town then
            v_new_last_x := v_tmp_int;
          end if;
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
          if not v_forced_safe_town then
            v_new_last_y := v_tmp_int;
          end if;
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
      if v_forced_safe_town then
        v_new_client_prefs := jsonb_set(jsonb_set(v_new_client_prefs, '{x}', to_jsonb(13), true), '{y}', to_jsonb(14), true);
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

  if p_patch ? 'items' then
    begin
      if jsonb_typeof(p_patch->'items') <> 'array'
         or jsonb_array_length(p_patch->'items') > 1150 then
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
               'identify_scroll',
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

          if v_item_bag_slot is not null and (v_item_bag_slot < 0 or v_item_bag_slot > 1099) then
            v_items_valid := false;
            exit;
          end if;

          if v_elem ? 'identified' and jsonb_typeof(v_elem->'identified') = 'boolean' then
            v_item_identified := (v_elem->>'identified')::boolean;
          else
            v_item_identified := true;
          end if;

          if v_item_equipped and not v_item_identified then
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
            if not v_is_gm and v_new_level < v_req_equip_lv then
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
      v_existing_rs_counts := '{}'::jsonb;
      for v_rs_rec in
        select ci.item_id,
               public.sanitize_equip_random_stats(ci.random_stats, coalesce(ci.identified, true)) as clean_rs
          from public.character_items ci
         where ci.character_id = v_char.id
           and coalesce(ci.identified, true) = true
           and ci.random_stats is not null
           and ci.random_stats <> '{}'::jsonb
      loop
        if v_rs_rec.clean_rs <> '{}'::jsonb then
          v_rs_sig := v_rs_rec.item_id || '|' || v_rs_rec.clean_rs::text;
          v_existing_rs_counts := jsonb_set(
            v_existing_rs_counts,
            array[v_rs_sig],
            to_jsonb(coalesce((v_existing_rs_counts->>v_rs_sig)::int, 0) + 1),
            true
          );
        end if;
      end loop;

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
        v_item_bound := v_is_gm or coalesce((v_elem->>'bound')::boolean, false) or (v_item_id = 'bound_abyss_crystal');
        v_item_locked := case
          when (v_item_equipped or v_item_equip_slot is not null)
               and v_elem ? 'locked'
               and jsonb_typeof(v_elem->'locked') = 'boolean'
            then (v_elem->>'locked')::boolean
          else false
        end;

        v_is_hero_plus_equip := v_item_id in (
          'sword_judgment', 'sword_hellfire', 'bow_abyss', 'staff_ember', 'dual_thunder',
          'helm_tomblord', 'armor_goldplate', 'wyrmscale_crest_helm',
          'wyrmscale_plate_armor', 'archwyrm_heart_aegis', 'neck_archwyrm_fang',
          'sword_oath', 'wp_elf_3', 'wp_wiz_3', 'dual_obsidian', 'ar_armor_hero', 'ar_sub_hero',
          'craft_sword_ashforged', 'craft_bow_ironwood', 'craft_staff_ashbone', 'craft_dual_fangblade',
          'craft_helm_ashguard', 'craft_armor_hellforged', 'craft_sub_boneward', 'craft_sub_ember_talisman',
          'bonecarved_greatsword', 'bonecarved_longbow', 'wraithbone_staff', 'shadowbone_twinblade',
          'ancient_skull_helm', 'ancient_bone_armor', 'cloak_abyss_veil', 'gloves_wyrm_grip',
          'boots_ash_strider', 'ring_abyss_seal'
        );

        if not v_item_equipped
           and v_item_equip_slot is not null
           and v_is_hero_plus_equip
           and v_elem ? 'identified'
           and jsonb_typeof(v_elem->'identified') = 'boolean'
           and (v_elem->>'identified')::boolean = false then
          v_item_identified := false;
          v_item_affix_id := null;
          v_item_random_stats := '{}'::jsonb;
        else
          v_item_identified := true;
          v_item_random_stats := '{}'::jsonb;
          if (v_item_equipped or v_item_equip_slot is not null)
             and v_elem ? 'random_stats'
             and jsonb_typeof(v_elem->'random_stats') = 'object' then
            v_cand_rs := public.sanitize_equip_random_stats(v_elem->'random_stats', true);
            if v_cand_rs <> '{}'::jsonb then
              v_rs_sig := v_item_id || '|' || v_cand_rs::text;
              v_rs_rem := coalesce((v_existing_rs_counts->>v_rs_sig)::int, 0);
              if v_rs_rem > 0 then
                v_item_random_stats := v_cand_rs;
                v_existing_rs_counts := jsonb_set(
                  v_existing_rs_counts,
                  array[v_rs_sig],
                  to_jsonb(v_rs_rem - 1),
                  true
                );
              end if;
            end if;
          end if;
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
          v_item_id,
          v_item_enhance::smallint,
          v_item_qty,
          v_item_bag_slot::smallint,
          v_item_equip_slot,
          v_item_equipped,
          v_item_durability::smallint,
          v_item_bound,
          v_item_affix_id,
          v_item_identified,
          v_item_random_stats,
          v_item_locked
        );
      end loop;

      v_accepted := array_append(v_accepted, 'items');
    else
      v_rejected := array_append(v_rejected, 'items');
    end if;
  end if;

  update public.characters
     set level = v_new_level,
         ancient_relic = v_new_ancient_relic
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

  v_relic_power_bonus := public.calc_ancient_relic_power_bonus(v_char.id);
  v_new_power_score := (v_new_level::int * 120) + (v_enhance_sum * 45) + v_relic_power_bonus;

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
         ancient_relic = v_new_ancient_relic,
         updated_at = v_now
   where id = v_char.id;

  if v_new_level <> v_char.level
     or abs((v_new_cur + v_new_warehouse_cur) - (v_char.cur + v_char.warehouse_cur)) >= 500000
     or coalesce(array_length(v_rejected, 1), 0) > 0 then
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
      'is_gm', v_is_gm,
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
      'equip_collection', coalesce(v_char.equip_collection, '[]'::jsonb),
      'proof_tower', coalesce(v_char.proof_tower, '{}'::jsonb),
      'ancient_relic', v_new_ancient_relic,
      'abyss_rift', public.sanitize_abyss_rift_progress(v_char.abyss_rift),
      'synced_at', v_now
    )
  );
end;
$$;

-- ----------------------------------------------------------------------------
-- 7) RPC: public.api_gm_action(text, text, jsonb) — C34 본문 100% 보존 + 심연의 균열 티어 테스트 명령 추가
-- ----------------------------------------------------------------------------
create or replace function public.api_gm_action(
  p_session_token text,
  p_action text,
  p_payload jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_token text := trim(coalesce(p_session_token, ''));
  v_token_hash text;
  v_action text := lower(trim(coalesce(p_action, '')));
  v_args jsonb := case
    when p_payload is not null and jsonb_typeof(p_payload) = 'object' then p_payload
    else '{}'::jsonb
  end;
  v_now timestamptz := now();
  v_now_ms bigint := floor(extract(epoch from v_now) * 1000)::bigint;
  v_char_id uuid;
  v_char public.characters%rowtype;
  v_st record;
  v_enhance_sum int := 0;
  v_new_max_hp int := 240;
  v_new_power int := 120;

  v_target_lv int;
  v_target_class text;
  v_cur_mode text;
  v_cur_amount bigint;
  v_new_cur bigint;
  v_target_align int;
  v_prefs jsonb;

  v_haste_on boolean;
  v_form_id text;
  v_dur_sec bigint;
  v_until_ms bigint;
  v_s2_item text;
  v_tempo jsonb;

  v_item_id text;
  v_slot text;
  v_qty int;
  v_enhance int;
  v_identified boolean;
  v_affix_id text;
  v_affix_tier int;
  v_rs jsonb;
  v_is_hero_plus boolean;
  v_existing_row_id bigint;
  v_free_slot int;
  v_spawn_cnt int;
  v_i int;

  v_kit_rec record;
  v_include_locked boolean;
  v_deleted_cnt int := 0;

  v_map_id text;
  v_map_x int;
  v_map_y int;

  v_pt_stage int;
  v_pt_reset boolean;
  v_pt_json jsonb;

  v_ar_tier int;
  v_ar_reset boolean;
  v_ar_rift_json jsonb;

  v_col_elem text;
  v_col_arr jsonb := '[]'::jsonb;

  v_ar jsonb;
  v_add_relic_exp bigint;

  v_notice_msg text;
  v_notice_tone text;
  v_notice_id bigint := null;
  v_summary text := '';
begin
  if v_token = '' then
    return jsonb_build_object('ok', false, 'code', 'INVALID_SESSION', 'error', '세션이 유효하지 않습니다.');
  end if;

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

  if not coalesce(v_char.is_gm, false) then
    insert into public.audit_log (rpc_name, actor_character_id, payload, ok)
    values (
      'api_gm_action',
      v_char.id,
      jsonb_build_object('action', v_action, 'denied', 'FORBIDDEN_NOT_GM'),
      false
    );
    return jsonb_build_object(
      'ok', false,
      'code', 'FORBIDDEN_NOT_GM',
      'error', '운영자 권한이 없는 캐릭터입니다.'
    );
  end if;

  if v_action = 'set_level' then
    v_target_lv := greatest(1, least(60, coalesce((v_args->>'level')::int, v_char.level)));
    update public.characters
       set level = v_target_lv::smallint,
           exp = 0,
           stat_points = greatest(0, (v_target_lv - 1) * 3)::smallint,
           updated_at = v_now
     where id = v_char.id;
    v_summary := '레벨을 Lv.' || v_target_lv::text || ' 로 설정했습니다.';

  elsif v_action = 'set_class' then
    v_target_class := lower(trim(coalesce(v_args->>'class_id', '')));
    if v_target_class not in ('knight', 'elf', 'wizard', 'dark') then
      return jsonb_build_object('ok', false, 'code', 'INVALID_CLASS', 'error', '유효하지 않은 직업 코드입니다.');
    end if;

    v_tempo := coalesce(v_char.active_tempo_buffs, '{}'::jsonb);
    if jsonb_typeof(v_tempo) = 'object' and coalesce((v_tempo->>'stage2UntilMs')::bigint, 0) > v_now_ms then
      v_s2_item := case v_target_class
        when 'elf' then 'gale_essence'
        when 'wizard' then 'arcane_focus_tonic'
        else 'valor_draught'
      end;
      v_tempo := jsonb_set(v_tempo, '{stage2ItemId}', to_jsonb(v_s2_item), true);
    end if;

    v_prefs := coalesce(v_char.client_prefs, '{}'::jsonb) - 'className' - 'talents';

    update public.characters
       set class_id = v_target_class,
           active_tempo_buffs = v_tempo,
           client_prefs = v_prefs,
           updated_at = v_now
     where id = v_char.id;
    v_summary := '직업을 ' || v_target_class || ' 로 전환했습니다.';

  elsif v_action = 'set_currency' then
    v_cur_mode := lower(trim(coalesce(v_args->>'mode', 'add')));
    v_cur_amount := greatest(0::bigint, least(999999999::bigint, coalesce(round((v_args->>'amount')::numeric)::bigint, 0)));
    if v_cur_mode = 'set' then
      v_new_cur := v_cur_amount;
    else
      v_new_cur := least(999999999::bigint, greatest(0::bigint, v_char.cur + v_cur_amount));
    end if;
    update public.characters
       set cur = v_new_cur,
           updated_at = v_now
     where id = v_char.id;
    v_summary := '보유 뎅을 ' || v_new_cur::text || ' 뎅으로 갱신했습니다.';

  elsif v_action = 'set_alignment' then
    v_target_align := greatest(0, least(1000, coalesce(round((v_args->>'alignment')::numeric)::int, 500)));
    insert into public.alignments (character_id, value, alignment_score, updated_at)
    values (v_char.id, v_target_align, v_target_align, v_now)
    on conflict (character_id)
    do update set
      value = excluded.value,
      alignment_score = excluded.alignment_score,
      updated_at = v_now;

    if v_target_align >= 300 then
      v_prefs := coalesce(v_char.client_prefs, '{}'::jsonb) - 'sanctuaryShackleUntilMs';
      update public.characters
         set client_prefs = v_prefs,
             updated_at = v_now
       where id = v_char.id;
    end if;
    v_summary := '성향치를 ' || v_target_align::text || ' 으로 설정했습니다.';

  elsif v_action = 'unlock_all_mastery' then
    if coalesce((v_args->>'include_collection')::boolean, false)
       and v_args ? 'collection_seals'
       and jsonb_typeof(v_args->'collection_seals') = 'array' then
      for v_col_elem in select jsonb_array_elements_text(v_args->'collection_seals')
      loop
        if v_col_elem ~ '^[a-z0-9_]+:[a-z0-9_+]+$' and jsonb_array_length(v_col_arr) < 160 then
          v_col_arr := v_col_arr || to_jsonb(v_col_elem);
        end if;
      end loop;
      update public.characters
         set unlocked_skills = '["ironwall_roar","spirit_pierce_arrow","holy_light_judgment","abyss_fang"]'::jsonb,
             unlocked_companions = '["ash_wolf_familiar","abyss_bone_sentinel","verdant_wind_spirit","hellfire_ember_spirit"]'::jsonb,
             active_companion_id = coalesce(v_char.active_companion_id, 'hellfire_ember_spirit'),
             equip_collection = v_col_arr,
             updated_at = v_now
       where id = v_char.id;
      v_summary := '궁극 비전 각인서 4종 · 동행 4종 · 장비 수집 인장을 일괄 해금했습니다.';
    else
      update public.characters
         set unlocked_skills = '["ironwall_roar","spirit_pierce_arrow","holy_light_judgment","abyss_fang"]'::jsonb,
             unlocked_companions = '["ash_wolf_familiar","abyss_bone_sentinel","verdant_wind_spirit","hellfire_ember_spirit"]'::jsonb,
             active_companion_id = coalesce(v_char.active_companion_id, 'hellfire_ember_spirit'),
             updated_at = v_now
       where id = v_char.id;
      v_summary := '궁극 비전 각인서 4종 및 동행 4종을 모두 해금했습니다.';
    end if;

  elsif v_action = 'reset_collection' then
    update public.characters
       set equip_collection = '[]'::jsonb,
           updated_at = v_now
     where id = v_char.id;
    v_summary := '장비 수집 도감을 초기화했습니다.';

  elsif v_action = 'grant_relic_exp' then
    v_add_relic_exp := greatest(1::bigint, least(100000000::bigint, coalesce(round((v_args->>'amount')::numeric)::bigint, 5000000)));
    v_ar := public.sanitize_ancient_relic(v_char.ancient_relic);
    v_ar := jsonb_set(
      v_ar,
      '{earned_exp}',
      to_jsonb(least(9999999999::bigint, coalesce((v_ar->>'earned_exp')::bigint, 0) + v_add_relic_exp)),
      true
    );
    update public.characters
       set level = 60,
           exp = 0,
           ancient_relic = v_ar,
           updated_at = v_now
     where id = v_char.id;
    v_summary := 'Lv.60 만렙 유물 초과 경험치 +' || v_add_relic_exp::text || ' EXP 를 지급했습니다.';

  elsif v_action = 'max_ancient_relics' then
    v_ar := public.sanitize_ancient_relic(v_char.ancient_relic);
    v_ar := jsonb_set(
      v_ar,
      '{relics}',
      '{"relic_crimson_blade":10,"relic_iron_bastion":10,"relic_arcane_chalice":10,"relic_wyrm_sovereign":10}'::jsonb,
      true
    );
    update public.characters
       set level = 60,
           exp = 0,
           ancient_relic = v_ar,
           updated_at = v_now
     where id = v_char.id;
    v_summary := '4대 고대 유물 각인(총 40단계)을 모두 최고 단계로 해금했습니다.';

  elsif v_action = 'max_slot_awakenings' then
    v_ar := public.sanitize_ancient_relic(v_char.ancient_relic);
    v_ar := jsonb_set(
      v_ar,
      '{slot_awakenings}',
      '{"weapon":5,"sub":5,"helm":5,"armor":5,"cloak":5,"gloves":5,"boots":5,"ring1":5,"ring2":5,"necklace":5}'::jsonb,
      true
    );
    update public.characters
       set level = 60,
           exp = 0,
           ancient_relic = v_ar,
           updated_at = v_now
     where id = v_char.id;
    v_summary := '10-슬롯 장비 각성(총 ★50성)을 모두 최고 성급으로 개방했습니다.';

  elsif v_action = 'reset_ancient_relics' then
    update public.characters
       set ancient_relic = '{}'::jsonb,
           updated_at = v_now
     where id = v_char.id;
    v_summary := '고대 유물 각인 및 10-슬롯 장비 각성 상태를 초기화했습니다.';

  elsif v_action = 'apply_tempo_buff' then
    v_dur_sec := greatest(0::bigint, least(86400::bigint, coalesce(round((v_args->>'duration_sec')::numeric)::bigint, 3600)));
    v_haste_on := coalesce((v_args->>'haste')::boolean, true);
    v_form_id := nullif(trim(coalesce(v_args->>'form_id', '')), '');

    if v_dur_sec = 0 or (not v_haste_on and v_form_id is null) then
      v_tempo := jsonb_build_object(
        'stage1UntilMs', 0,
        'stage2ItemId', null,
        'stage2UntilMs', 0,
        'activeFormId', null,
        'formUntilMs', 0,
        'preferredFormId', 'auto_highest'
      );
      v_summary := '가속 및 전술 형상 버프를 해제했습니다.';
    else
      if v_form_id is not null and v_form_id not in (
        'form_vanguard_recruit',
        'form_iron_hound',
        'form_ashen_stalker',
        'form_crimson_warden',
        'form_abyss_reaper',
        'form_valtra_archon',
        'form_heroic_awakening'
      ) then
        return jsonb_build_object('ok', false, 'code', 'INVALID_FORM_ID', 'error', '유효하지 않은 전술 형상 ID입니다.');
      end if;

      v_until_ms := v_now_ms + (v_dur_sec * 1000::bigint);
      v_s2_item := case v_char.class_id
        when 'elf' then 'gale_essence'
        when 'wizard' then 'arcane_focus_tonic'
        else 'valor_draught'
      end;

      v_tempo := coalesce(v_char.active_tempo_buffs, '{}'::jsonb);
      v_tempo := jsonb_build_object(
        'stage1UntilMs', case when v_haste_on then v_until_ms else coalesce((v_tempo->>'stage1UntilMs')::bigint, 0) end,
        'stage2ItemId', case when v_haste_on then v_s2_item else v_tempo->>'stage2ItemId' end,
        'stage2UntilMs', case when v_haste_on then v_until_ms else coalesce((v_tempo->>'stage2UntilMs')::bigint, 0) end,
        'activeFormId', coalesce(v_form_id, v_tempo->>'activeFormId'),
        'formUntilMs', case when v_form_id is not null then v_until_ms else coalesce((v_tempo->>'formUntilMs')::bigint, 0) end,
        'preferredFormId', coalesce(v_form_id, nullif(v_tempo->>'preferredFormId', ''), 'auto_highest')
      );
      v_summary := '가속·전술 형상 테스트 버프를 즉시 적용했습니다.';
    end if;

    update public.characters
       set active_tempo_buffs = v_tempo,
           updated_at = v_now
     where id = v_char.id;

  elsif v_action = 'grant_item' then
    v_item_id := trim(coalesce(v_args->>'item_id', ''));
    v_slot := public.gm_resolve_item_slot(v_item_id);
    if v_slot is null then
      return jsonb_build_object('ok', false, 'code', 'INVALID_ITEM_ID', 'error', '존재하지 않는 아이템 ID입니다.');
    end if;

    if v_slot in ('consumable', 'material') then
      v_qty := greatest(1, least(9999, coalesce((v_args->>'qty')::int, 10)));
      select ci.id
        into v_existing_row_id
        from public.character_items ci
       where ci.character_id = v_char.id
         and ci.equipped = false
         and ci.equip_slot is null
         and ci.item_id = v_item_id
         and coalesce(ci.bag_slot, 0) < 1000
       order by ci.id asc
       limit 1;

      if v_existing_row_id is not null then
        update public.character_items
           set qty = least(9999, qty + v_qty),
               bound = true
         where id = v_existing_row_id;
      else
        insert into public.character_items (
          character_id, item_id, enhance, qty, bag_slot, equip_slot,
          equipped, durability, bound, affix_id, identified, random_stats, locked
        )
        values (
          v_char.id, v_item_id, 0, v_qty, null, null,
          false, 100, true, null, true, '{}'::jsonb, false
        );
      end if;
      v_summary := '[귀속] ' || v_item_id || ' ×' || v_qty::text || ' 지급 완료';
    else
      v_spawn_cnt := greatest(1, least(10, coalesce((v_args->>'qty')::int, 1)));
      v_enhance := greatest(0, least(30, coalesce((v_args->>'enhance')::int, 0)));
      v_is_hero_plus := v_item_id in (
        'sword_judgment', 'sword_hellfire', 'bow_abyss', 'staff_ember', 'dual_thunder',
        'helm_tomblord', 'armor_goldplate', 'wyrmscale_crest_helm',
        'wyrmscale_plate_armor', 'archwyrm_heart_aegis', 'neck_archwyrm_fang',
        'sword_oath', 'wp_elf_3', 'wp_wiz_3', 'dual_obsidian', 'ar_armor_hero', 'ar_sub_hero',
        'craft_sword_ashforged', 'craft_bow_ironwood', 'craft_staff_ashbone', 'craft_dual_fangblade',
        'craft_helm_ashguard', 'craft_armor_hellforged', 'craft_sub_boneward', 'craft_sub_ember_talisman',
        'bonecarved_greatsword', 'bonecarved_longbow', 'wraithbone_staff', 'shadowbone_twinblade',
        'ancient_skull_helm', 'ancient_bone_armor', 'cloak_abyss_veil', 'gloves_wyrm_grip',
        'boots_ash_strider', 'ring_abyss_seal'
      );

      v_identified := case
        when v_args ? 'identified' and jsonb_typeof(v_args->'identified') = 'boolean'
          then (v_args->>'identified')::boolean
        else true
      end;
      if not v_is_hero_plus then
        v_identified := true;
      end if;

      if not v_identified then
        v_affix_id := null;
        v_rs := '{}'::jsonb;
      else
        v_affix_id := nullif(lower(trim(coalesce(v_args->>'affix_id', ''))), '');
        if v_affix_id is not null and v_affix_id not in (
          'keen', 'fierce', 'sturdy', 'vital',
          'arcane', 'vampiric', 'avarice', 'warding'
        ) then
          return jsonb_build_object('ok', false, 'code', 'INVALID_AFFIX_ID', 'error', '유효하지 않은 감정 접두 ID입니다.');
        end if;
        if v_affix_id is not null then
          v_affix_tier := greatest(1, least(5, coalesce((v_args->>'affix_tier')::int, 5)));
          v_rs := jsonb_build_object('affix_tier', v_affix_tier);
        else
          v_rs := '{}'::jsonb;
        end if;
      end if;

      for v_i in 1..v_spawn_cnt
      loop
        select gs.slot_no
          into v_free_slot
          from generate_series(50, 199) as gs(slot_no)
         where not exists (
           select 1
             from public.character_items ci
            where ci.character_id = v_char.id
              and ci.equipped = false
              and ci.bag_slot = gs.slot_no
         )
         order by gs.slot_no asc
         limit 1;

        if v_free_slot is null then
          select gs.slot_no
            into v_free_slot
            from generate_series(0, 49) as gs(slot_no)
           where not exists (
             select 1
               from public.character_items ci
              where ci.character_id = v_char.id
                and ci.equipped = false
                and ci.bag_slot = gs.slot_no
           )
           order by gs.slot_no asc
           limit 1;
        end if;

        if v_free_slot is null then
          return jsonb_build_object('ok', false, 'code', 'BAG_FULL', 'error', '가방 장비 슬롯이 가득 찼습니다. 먼저 가방을 정리해주세요.');
        end if;

        insert into public.character_items (
          character_id, item_id, enhance, qty, bag_slot, equip_slot,
          equipped, durability, bound, affix_id, identified, random_stats, locked
        )
        values (
          v_char.id, v_item_id, v_enhance::smallint, 1, v_free_slot::smallint, v_slot,
          false, 100, true, v_affix_id, v_identified, v_rs, false
        );
      end loop;
      v_summary := '[귀속] +' || v_enhance::text || ' ' || v_item_id || ' ×' || v_spawn_cnt::text || ' 지급 완료';
    end if;

  elsif v_action = 'grant_test_kit' then
    for v_kit_rec in
      select *
        from (values
          ('identify_scroll', 300),
          ('weapon_scroll', 300),
          ('armor_scroll', 300),
          ('blessed_scroll', 300),
          ('arcane_leap_scroll', 200),
          ('bound_abyss_crystal', 500),
          ('abyssal_bone_shard', 500),
          ('black_wyrm_scale', 200),
          ('archwyrm_flame_heart', 100),
          ('ancient_dragon_relic', 200),
          ('star_iron', 200),
          ('ash_iron_ore', 300),
          ('mutated_beast_hide', 300),
          ('ancient_bone_shard', 300),
          ('hellfire_ember', 300),
          ('arcane_parchment_scrap', 300),
          ('conc_potion', 500),
          ('whisper_return_scroll', 100),
          ('random_leap_scroll', 100),
          ('swift_elixir', 100),
          ('valor_draught', 100),
          ('gale_essence', 100),
          ('arcane_focus_tonic', 100),
          ('form_imprint_scroll', 100),
          ('soul_bond_stone', 100)
        ) as t(item_id, add_qty)
    loop
      select ci.id
        into v_existing_row_id
        from public.character_items ci
       where ci.character_id = v_char.id
         and ci.equipped = false
         and ci.equip_slot is null
         and ci.item_id = v_kit_rec.item_id
         and coalesce(ci.bag_slot, 0) < 1000
       order by ci.id asc
       limit 1;

      if v_existing_row_id is not null then
        update public.character_items
           set qty = least(9999, qty + v_kit_rec.add_qty),
               bound = true
         where id = v_existing_row_id;
      else
        insert into public.character_items (
          character_id, item_id, enhance, qty, bag_slot, equip_slot,
          equipped, durability, bound, affix_id, identified, random_stats, locked
        )
        values (
          v_char.id, v_kit_rec.item_id, 0, v_kit_rec.add_qty, null, null,
          false, 100, true, null, true, '{}'::jsonb, false
        );
      end if;
    end loop;
    v_summary := '강화·감정·제작·도핑 테스트 보급 세트(25종, 전량 귀속)를 지급했습니다.';

  elsif v_action = 'clear_bag' then
    v_include_locked := coalesce((v_args->>'include_locked')::boolean, false);
    delete from public.character_items ci
     where ci.character_id = v_char.id
       and ci.equipped = false
       and coalesce(ci.bag_slot, 0) < 1000
       and (v_include_locked or coalesce(ci.locked, false) = false);
    get diagnostics v_deleted_cnt = row_count;
    v_summary := '가방 미장착 아이템 ' || v_deleted_cnt::text || '건을 비웠습니다.';

  elsif v_action = 'teleport_map' then
    v_map_id := trim(coalesce(v_args->>'map_id', 'whisper_isle'));
    if v_map_id not in (
      'whisper_isle', 'dawn_meadow', 'ash_forest', 'waveend_isle',
      'scale_valley', 'hellfire_plain', 'forgotten_crypt_b1', 'forgotten_crypt_b2',
      'abyss_altar_b3', 'sanctuary_citadel', 'black_scale_canyon', 'ashen_wyrm_lair'
    ) then
      return jsonb_build_object('ok', false, 'code', 'INVALID_MAP_ID', 'error', '유효하지 않은 맵 ID입니다.');
    end if;
    v_map_x := greatest(1, least(180, coalesce(round((v_args->>'x')::numeric)::int, 13)));
    v_map_y := greatest(1, least(180, coalesce(round((v_args->>'y')::numeric)::int, 15)));
    v_prefs := jsonb_set(
      jsonb_set(coalesce(v_char.client_prefs, '{}'::jsonb) - 'sanctuaryShackleUntilMs', '{x}', to_jsonb(v_map_x), true),
      '{y}',
      to_jsonb(v_map_y),
      true
    );
    update public.characters
       set last_map = v_map_id,
           zone_id = v_map_id,
           last_x = v_map_x,
           last_y = v_map_y,
           client_prefs = v_prefs,
           updated_at = v_now
     where id = v_char.id;
    v_summary := v_map_id || ' 지역으로 즉시 이동했습니다.';

  elsif v_action = 'set_proof_tower' then
    v_pt_reset := coalesce((v_args->>'reset')::boolean, false);
    if v_pt_reset then
      v_pt_json := '{}'::jsonb;
      v_summary := '증명의 탑 진행 기록을 초기화했습니다.';
    else
      v_pt_stage := greatest(0, least(20, coalesce((v_args->>'highest_stage')::int, 0)));
      v_pt_json := jsonb_build_object(
        'highest_stage', v_pt_stage,
        'best_highest_ms', case when v_pt_stage > 0 then 30000 else null end,
        'total_clears', greatest(v_pt_stage, coalesce((v_char.proof_tower->>'total_clears')::int, 0)),
        'claimed_week_cycle', v_char.proof_tower->>'claimed_week_cycle'
      );
      v_summary := '증명의 탑 최고 돌파 단계를 ' || v_pt_stage::text || '단계로 설정했습니다.';
    end if;
    update public.characters
       set proof_tower = v_pt_json,
           updated_at = v_now
     where id = v_char.id;

  elsif v_action in ('unlock_abyss_rift', 'set_abyss_rift_tier') then
    v_ar_reset := coalesce((v_args->>'reset')::boolean, false);
    if v_ar_reset then
      v_ar_rift_json := '{}'::jsonb;
      v_summary := '심연의 균열 토벌전 진행 기록 및 주간 횟수를 초기화했습니다.';
    else
      v_ar_tier := greatest(0, least(4, coalesce((v_args->>'highest_tier')::int, (v_args->>'tier')::int, 4)));
      v_ar_rift_json := public.sanitize_abyss_rift_progress(
        jsonb_build_object(
          'highest_tier', v_ar_tier,
          'claimed_tiers', coalesce(v_char.abyss_rift->'claimed_tiers', '[]'::jsonb),
          'best_clear_ms', coalesce(v_char.abyss_rift->'best_clear_ms', '{}'::jsonb),
          'best_highest_ms', case when v_ar_tier > 0 then coalesce((v_char.abyss_rift->>'best_highest_ms')::int, 45000) else null end,
          'weekly_epoch', v_char.abyss_rift->>'weekly_epoch',
          'weekly_clears', case when coalesce((v_args->>'reset_weekly')::boolean, false) then 0 else coalesce((v_char.abyss_rift->>'weekly_clears')::int, 0) end,
          'total_clears', greatest(v_ar_tier, coalesce((v_char.abyss_rift->>'total_clears')::int, 0))
        )
      );
      v_summary := '심연의 균열 최고 토벌 단계를 ' || v_ar_tier::text || '티어(1~' || least(4, v_ar_tier + 1)::text || '티어 입장 가능)로 설정했습니다.';
    end if;
    update public.characters
       set abyss_rift = v_ar_rift_json,
           updated_at = v_now
     where id = v_char.id;

  elsif v_action = 'post_notice' then
    v_notice_msg := trim(coalesce(v_args->>'message', ''));
    v_notice_tone := lower(trim(coalesce(v_args->>'tone', 'gold')));
    if v_notice_tone not in ('gold', 'red') then
      v_notice_tone := 'gold';
    end if;
    if char_length(v_notice_msg) < 1 or char_length(v_notice_msg) > 60 then
      return jsonb_build_object('ok', false, 'code', 'INVALID_MESSAGE', 'error', '공지 메시지는 1~60자로 입력해주세요.');
    end if;
    insert into public.notices (room_code, character_id, name_snapshot, tone, message)
    values (v_char.room_code, v_char.id, '[GM] ' || v_char.name, v_notice_tone, v_notice_msg)
    returning id into v_notice_id;
    v_summary := '전역 공지를 발송했습니다.';

  else
    return jsonb_build_object('ok', false, 'code', 'UNKNOWN_GM_ACTION', 'error', '지원하지 않는 운영자 명령입니다: ' || v_action);
  end if;

  select * into v_char from public.characters c where c.id = v_char_id;
  select * into v_st from public.calc_character_combat_stats(v_char.id);
  v_new_max_hp := greatest(1, coalesce(v_st.max_hp, 240));

  select coalesce(sum(ci.enhance), 0)::int
    into v_enhance_sum
    from public.character_items ci
   where ci.character_id = v_char.id
     and ci.equipped = true;

  v_new_power := (v_char.level::int * 120) + (v_enhance_sum * 45) + public.calc_ancient_relic_power_bonus(v_char.id);
  v_prefs := jsonb_set(coalesce(v_char.client_prefs, '{}'::jsonb), '{hp}', to_jsonb(v_new_max_hp), true);

  update public.characters
     set max_hp = v_new_max_hp,
         hp = case
           when v_action in ('set_level', 'set_class', 'max_ancient_relics', 'max_slot_awakenings') then v_new_max_hp
           else least(v_new_max_hp, greatest(1, coalesce(v_char.hp, v_new_max_hp)))
         end,
         power_score = v_new_power,
         client_prefs = case
           when v_action in ('set_level', 'set_class') then v_prefs
           else v_char.client_prefs
         end,
         updated_at = v_now
   where id = v_char.id;

  insert into public.audit_log (rpc_name, actor_character_id, payload, ok)
  values (
    'api_gm_action',
    v_char.id,
    jsonb_build_object(
      'action', v_action,
      'args', v_args,
      'summary', v_summary,
      'notice_id', v_notice_id
    ),
    true
  );

  return public.api_get_character(v_token)
    || jsonb_build_object(
      'gm_action', v_action,
      'gm_summary', v_summary,
      'notice_id', v_notice_id
    );
end;
$$;

-- ----------------------------------------------------------------------------
-- 8) RPC: public.api_health() — C34 본문 100% 보존 + C35 심연의 균열 메타 추가 (100인자 상한 안전 체이닝)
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
    'schema_version', '20270102110000_phase_c35_abyss_rift_party_raid',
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
    'proof_tower_max_stage', 20,
    'max_save_items', 1150,
    'map_count', 12,
    'equip_slot_count', 10,
    'equip_affixes_enabled', true,
    'equip_affix_count', 8,
    'equip_affix_tier_max', 5,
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
    'equip_slot_awakening_enabled', true,
    'equip_slot_awakening_max_star', 5
  ) || jsonb_build_object(
    'abyss_rift_raid_enabled', true,
    'abyss_rift_max_tier', 4,
    'abyss_rift_weekly_cap', 3
  );
end;
$$;

-- ----------------------------------------------------------------------------
-- 9) 실행 권한 명시적 회수·부여 및 PostgREST 스키마 캐시 리로드
-- ----------------------------------------------------------------------------
revoke all on function public.sanitize_abyss_rift_progress(jsonb) from public, anon, authenticated;

revoke all on function public.api_abyss_rift_complete(text, integer, integer) from public;
revoke all on function public.api_abyss_rift_rankings(text, integer) from public;
revoke all on function public.api_get_character(text) from public;
revoke all on function public.api_save_progress(text, jsonb) from public;
revoke all on function public.api_gm_action(text, text, jsonb) from public;
revoke all on function public.api_health() from public;

grant execute on function public.api_abyss_rift_complete(text, integer, integer) to anon, authenticated;
grant execute on function public.api_abyss_rift_rankings(text, integer) to anon, authenticated;
grant execute on function public.api_get_character(text) to anon, authenticated;
grant execute on function public.api_save_progress(text, jsonb) to anon, authenticated;
grant execute on function public.api_gm_action(text, text, jsonb) to anon, authenticated;
grant execute on function public.api_health() to anon, authenticated;

notify pgrst, 'reload schema';
