-- ============================================================================
-- 20270102130000_phase_c37_world_boss_void_invasion.sql
-- 발트라 연대기 Phase C37: 4번 엔드컨텐츠 — 월드 보스 '공허 침공' (서버 전체 공유 체력풀 · 2시간 강림 주기)
-- - 재실행 가능한 100% 멱등(Idempotent) SQL (2회 연속 실행 시 오류 0건)
-- - 신규 테이블 추가 0건 (코어 16 / 물리 19 테이블 상한 고정)
-- - public.characters.world_boss JSONB 단일 컬럼 멱등 확장
--   * 서버 전체 공유 체력풀은 별도 테이블 없이 동일 room_code 영웅들의 창(window)별
--     world_boss.{cur|prev} 슬롯 피해 합계로 권위 산출 (GM 9중 격리: 합계·순위·정산 전부 제외)
-- - 신규 서버 권위 RPC 3종:
--     1) public.api_world_boss_status(text)
--     2) public.api_world_boss_strike(text, bigint, integer)
--     3) public.api_world_boss_claim(text)
-- - 내부 보조 함수 8종 (anon/authenticated 실행 권한 회수):
--     sanitize_world_boss_progress, world_boss_slot_damage, world_boss_pool_hp,
--     world_boss_boss_name, world_boss_window_board, world_boss_compute_settlement,
--     world_boss_grant_items, world_boss_inventory_snapshot
-- - 기존 RPC 1종 C36 최신 본문 100% 보존 증분 확장: api_health
-- - 모든 SECURITY DEFINER 함수는 SET search_path = public, extensions 고정
-- - GOWON 공유 프로젝트 내 타 앱 보호 테이블(8종)은 절대 건드리지 않음:
--   gowon_accounts, gowon_rankings, gowon_lounge_chats, gowon_monthly_entries,
--   gowon_monthly_claims, gowon_attendance_claims, user_coupons, eosa_players
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1) public.characters 에 world_boss JSONB 컬럼 멱등 확장
-- ----------------------------------------------------------------------------
alter table public.characters
  add column if not exists world_boss jsonb not null default '{}'::jsonb;

comment on column public.characters.world_boss is
  'Phase C37: 월드 보스 공허 침공 진행 상태(window_idx/damage/strikes/settled 현재 창 슬롯, prev_window_idx/prev_damage/prev_settled 직전 창 슬롯, best_strike, total_strikes, lifetime_damage, kills, top_ranks)';

-- ----------------------------------------------------------------------------
-- 2) 내부 정규화 보조 함수: public.sanitize_world_boss_progress(jsonb)
-- ----------------------------------------------------------------------------
create or replace function public.sanitize_world_boss_progress(p_raw jsonb)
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
  v_win bigint := null;
  v_prev_win bigint := null;
  v_damage bigint := 0;
  v_strikes int := 0;
  v_settled boolean := false;
  v_prev_damage bigint := 0;
  v_prev_settled boolean := false;
  v_best bigint := 0;
  v_total_strikes int := 0;
  v_life bigint := 0;
  v_kills int := 0;
  v_top int := 0;
begin
  if jsonb_typeof(v_src->'window_idx') = 'number' then
    v_win := greatest(0, least(99999999, floor((v_src->>'window_idx')::numeric)::bigint));
  elsif jsonb_typeof(v_src->'windowIdx') = 'number' then
    v_win := greatest(0, least(99999999, floor((v_src->>'windowIdx')::numeric)::bigint));
  end if;

  if jsonb_typeof(v_src->'prev_window_idx') = 'number' then
    v_prev_win := greatest(0, least(99999999, floor((v_src->>'prev_window_idx')::numeric)::bigint));
  elsif jsonb_typeof(v_src->'prevWindowIdx') = 'number' then
    v_prev_win := greatest(0, least(99999999, floor((v_src->>'prevWindowIdx')::numeric)::bigint));
  end if;

  if v_win is not null then
    if jsonb_typeof(v_src->'damage') = 'number' then
      v_damage := greatest(0, least(999999999, floor((v_src->>'damage')::numeric)::bigint));
    end if;
    if jsonb_typeof(v_src->'strikes') = 'number' then
      v_strikes := greatest(0, least(9, floor((v_src->>'strikes')::numeric)::int));
    end if;
    v_settled := coalesce(v_src->'settled' = 'true'::jsonb, false);
  end if;

  if v_prev_win is not null then
    if jsonb_typeof(v_src->'prev_damage') = 'number' then
      v_prev_damage := greatest(0, least(999999999, floor((v_src->>'prev_damage')::numeric)::bigint));
    elsif jsonb_typeof(v_src->'prevDamage') = 'number' then
      v_prev_damage := greatest(0, least(999999999, floor((v_src->>'prevDamage')::numeric)::bigint));
    end if;
    v_prev_settled := coalesce(
      (v_src->'prev_settled' = 'true'::jsonb) or (v_src->'prevSettled' = 'true'::jsonb),
      false
    );
  end if;

  if jsonb_typeof(v_src->'best_strike') = 'number' then
    v_best := greatest(0, least(400000, floor((v_src->>'best_strike')::numeric)::bigint));
  elsif jsonb_typeof(v_src->'bestStrike') = 'number' then
    v_best := greatest(0, least(400000, floor((v_src->>'bestStrike')::numeric)::bigint));
  end if;

  if jsonb_typeof(v_src->'total_strikes') = 'number' then
    v_total_strikes := greatest(0, least(9999999, floor((v_src->>'total_strikes')::numeric)::int));
  elsif jsonb_typeof(v_src->'totalStrikes') = 'number' then
    v_total_strikes := greatest(0, least(9999999, floor((v_src->>'totalStrikes')::numeric)::int));
  end if;

  if jsonb_typeof(v_src->'lifetime_damage') = 'number' then
    v_life := greatest(0, least(9000000000000::bigint, floor((v_src->>'lifetime_damage')::numeric)::bigint));
  elsif jsonb_typeof(v_src->'lifetimeDamage') = 'number' then
    v_life := greatest(0, least(9000000000000::bigint, floor((v_src->>'lifetimeDamage')::numeric)::bigint));
  end if;

  if jsonb_typeof(v_src->'kills') = 'number' then
    v_kills := greatest(0, least(999999, floor((v_src->>'kills')::numeric)::int));
  end if;

  if jsonb_typeof(v_src->'top_ranks') = 'number' then
    v_top := greatest(0, least(999999, floor((v_src->>'top_ranks')::numeric)::int));
  elsif jsonb_typeof(v_src->'topRanks') = 'number' then
    v_top := greatest(0, least(999999, floor((v_src->>'topRanks')::numeric)::int));
  end if;

  return jsonb_build_object(
    'window_idx', v_win,
    'damage', v_damage,
    'strikes', v_strikes,
    'settled', v_settled,
    'best_strike', v_best,
    'prev_window_idx', v_prev_win,
    'prev_damage', v_prev_damage,
    'prev_settled', v_prev_settled,
    'total_strikes', v_total_strikes,
    'lifetime_damage', v_life,
    'kills', v_kills,
    'top_ranks', v_top
  );
exception when others then
  return jsonb_build_object(
    'window_idx', null,
    'damage', 0,
    'strikes', 0,
    'settled', false,
    'best_strike', 0,
    'prev_window_idx', null,
    'prev_damage', 0,
    'prev_settled', false,
    'total_strikes', 0,
    'lifetime_damage', 0,
    'kills', 0,
    'top_ranks', 0
  );
end;
$$;

-- ----------------------------------------------------------------------------
-- 3) 내부 보조 함수: 창별 슬롯 피해 조회 / 풀 체력 / 보스 이름
-- ----------------------------------------------------------------------------
create or replace function public.world_boss_slot_damage(p_wb jsonb, p_window bigint)
returns bigint
language plpgsql
immutable
set search_path = public
as $$
declare
  v_src jsonb := case
    when p_wb is not null and jsonb_typeof(p_wb) = 'object' then p_wb
    else '{}'::jsonb
  end;
begin
  if p_window is null then
    return 0;
  end if;
  if jsonb_typeof(v_src->'window_idx') = 'number'
     and jsonb_typeof(v_src->'damage') = 'number'
     and floor((v_src->>'window_idx')::numeric)::bigint = p_window then
    return greatest(0, least(999999999, floor((v_src->>'damage')::numeric)::bigint));
  end if;
  if jsonb_typeof(v_src->'prev_window_idx') = 'number'
     and jsonb_typeof(v_src->'prev_damage') = 'number'
     and floor((v_src->>'prev_window_idx')::numeric)::bigint = p_window then
    return greatest(0, least(999999999, floor((v_src->>'prev_damage')::numeric)::bigint));
  end if;
  return 0;
exception when others then
  return 0;
end;
$$;

create or replace function public.world_boss_pool_hp(p_boss_idx integer)
returns bigint
language sql
immutable
set search_path = public
as $$
  select case coalesce(p_boss_idx, 0)
    when 1 then 1300000::bigint
    when 2 then 1400000::bigint
    when 3 then 1500000::bigint
    else 1200000::bigint
  end;
$$;

create or replace function public.world_boss_boss_name(p_boss_idx integer)
returns text
language sql
immutable
set search_path = public
as $$
  select case coalesce(p_boss_idx, 0)
    when 1 then '공허 사령술사 네크로스'
    when 2 then '흑린 군단장 오브람'
    when 3 then '백골 성채 집정관 모르가스'
    else '잿불의 재앙룡 벨카르'
  end;
$$;

-- ----------------------------------------------------------------------------
-- 4) 내부 보조 함수: 동일 월드(room_code) 창별 피해 합계·참가자 수·상위 랭킹 (GM 제외, 무잠금 읽기)
-- ----------------------------------------------------------------------------
create or replace function public.world_boss_window_board(
  p_room_code text,
  p_window bigint,
  p_limit integer default 10
)
returns jsonb
language plpgsql
stable
set search_path = public
as $$
declare
  v_limit int := greatest(1, least(50, coalesce(p_limit, 10)));
  v_total bigint := 0;
  v_participants int := 0;
  v_ranking jsonb := '[]'::jsonb;
begin
  select coalesce(sum(t.dmg), 0)::bigint, count(*)::int
    into v_total, v_participants
    from (
      select public.world_boss_slot_damage(c.world_boss, p_window) as dmg
        from public.characters c
       where c.room_code = p_room_code
         and c.deleted_at is null
         and coalesce(c.is_gm, false) = false
         and c.world_boss <> '{}'::jsonb
    ) t
   where t.dmg > 0;

  select coalesce(
           jsonb_agg(
             jsonb_build_object(
               'rank', r.rn,
               'character_id', r.id,
               'nickname', r.name,
               'class_id', r.class_id,
               'level', r.level,
               'damage', r.dmg
             )
             order by r.rn
           ),
           '[]'::jsonb
         )
    into v_ranking
    from (
      select
        x.id,
        x.name,
        x.class_id,
        x.level,
        x.dmg,
        row_number() over (order by x.dmg desc, x.id asc) as rn
      from (
        select
          c.id,
          c.name,
          c.class_id,
          c.level,
          public.world_boss_slot_damage(c.world_boss, p_window) as dmg
        from public.characters c
        where c.room_code = p_room_code
          and c.deleted_at is null
          and coalesce(c.is_gm, false) = false
          and c.world_boss <> '{}'::jsonb
      ) x
      where x.dmg > 0
    ) r
   where r.rn <= v_limit;

  return jsonb_build_object(
    'total_damage', v_total,
    'participants', v_participants,
    'ranking', v_ranking
  );
end;
$$;

-- ----------------------------------------------------------------------------
-- 5) 내부 보조 함수: 창 종료 후 정산 보상 계산 (쓰기 0건)
--    - 기여도(풀 체력 1% 이상) 미달 시 보상 0
--    - 격파: 격파 보너스 12만 뎅 + 보스별 전리품 + 피해 순위 보너스 전액
--    - 미격파: 피해 순위 뎅 보너스의 50% (아이템 없음)
-- ----------------------------------------------------------------------------
create or replace function public.world_boss_compute_settlement(
  p_room_code text,
  p_window bigint,
  p_char_id uuid,
  p_damage bigint
)
returns jsonb
language plpgsql
stable
set search_path = public
as $$
declare
  v_boss int := (greatest(0, coalesce(p_window, 0)) % 4)::int;
  v_pool bigint := public.world_boss_pool_hp(v_boss);
  v_total bigint := 0;
  v_rank int := 0;
  v_defeated boolean := false;
  v_eligible boolean := false;
  v_cronia bigint := 0;
  v_items jsonb := '[]'::jsonb;
  v_tier text := null;
  v_tier_cronia bigint := 0;
  v_tier_items jsonb := '[]'::jsonb;
  v_dmg bigint := greatest(0, coalesce(p_damage, 0));
begin
  select coalesce(sum(t.dmg), 0)::bigint
    into v_total
    from (
      select public.world_boss_slot_damage(c.world_boss, p_window) as dmg
        from public.characters c
       where c.room_code = p_room_code
         and c.deleted_at is null
         and coalesce(c.is_gm, false) = false
         and c.world_boss <> '{}'::jsonb
    ) t
   where t.dmg > 0;

  v_defeated := v_total >= v_pool;
  v_eligible := v_dmg > 0 and (v_dmg * 1000) >= (v_pool * 10);

  select r.rn::int
    into v_rank
    from (
      select
        x.id,
        row_number() over (order by x.dmg desc, x.id asc) as rn
      from (
        select
          c.id,
          public.world_boss_slot_damage(c.world_boss, p_window) as dmg
        from public.characters c
        where c.room_code = p_room_code
          and c.deleted_at is null
          and coalesce(c.is_gm, false) = false
          and c.world_boss <> '{}'::jsonb
      ) x
      where x.dmg > 0
    ) r
   where r.id = p_char_id;
  v_rank := coalesce(v_rank, 0);

  if v_eligible then
    if v_defeated then
      v_cronia := v_cronia + 120000;
      v_items := v_items || jsonb_build_array(
        jsonb_build_object('item_id', 'blessed_scroll', 'qty', 1, 'bound', false)
      );
      case v_boss
        when 1 then
          v_items := v_items || jsonb_build_array(
            jsonb_build_object('item_id', 'abyssal_bone_shard', 'qty', 4, 'bound', false)
          );
        when 2 then
          v_items := v_items || jsonb_build_array(
            jsonb_build_object('item_id', 'black_wyrm_scale', 'qty', 3, 'bound', false)
          );
        when 3 then
          v_items := v_items || jsonb_build_array(
            jsonb_build_object('item_id', 'abyssal_bone_shard', 'qty', 3, 'bound', false),
            jsonb_build_object('item_id', 'star_iron', 'qty', 3, 'bound', false)
          );
        else
          v_items := v_items || jsonb_build_array(
            jsonb_build_object('item_id', 'archwyrm_flame_heart', 'qty', 1, 'bound', false)
          );
      end case;
    end if;

    if v_rank = 1 then
      v_tier := 'first';
      v_tier_cronia := 300000;
      v_tier_items := jsonb_build_array(
        jsonb_build_object('item_id', 'arcane_leap_scroll', 'qty', 2, 'bound', false),
        jsonb_build_object('item_id', 'archwyrm_flame_heart', 'qty', 2, 'bound', false)
      );
    elsif v_rank between 2 and 3 then
      v_tier := 'top3';
      v_tier_cronia := 150000;
      v_tier_items := jsonb_build_array(
        jsonb_build_object('item_id', 'archwyrm_flame_heart', 'qty', 1, 'bound', false)
      );
    elsif v_rank between 4 and 10 then
      v_tier := 'top10';
      v_tier_cronia := 60000;
      v_tier_items := jsonb_build_array(
        jsonb_build_object('item_id', 'black_wyrm_scale', 'qty', 2, 'bound', false)
      );
    end if;

    if v_tier is not null then
      if v_defeated then
        v_cronia := v_cronia + v_tier_cronia;
        v_items := v_items || v_tier_items;
      else
        v_cronia := v_cronia + ((v_tier_cronia * 50) / 100);
      end if;
    end if;
  end if;

  return jsonb_build_object(
    'window_idx', p_window,
    'boss_idx', v_boss,
    'pool_hp', v_pool,
    'pool_damage', v_total,
    'defeated', v_defeated,
    'eligible', v_eligible,
    'rank', v_rank,
    'rank_tier', v_tier,
    'damage', v_dmg,
    'reward_cur', v_cronia,
    'reward_items', v_items
  );
end;
$$;

-- ----------------------------------------------------------------------------
-- 6) 내부 보조 함수: 보상 아이템 가방 적재 (가방 50칸 초과 시 전량 롤백 후 false 반환)
--    - 호출 전 character_items 행 잠금은 호출 RPC가 수행
-- ----------------------------------------------------------------------------
create or replace function public.world_boss_grant_items(
  p_char_id uuid,
  p_items jsonb,
  p_is_gm boolean default false
)
returns boolean
language plpgsql
set search_path = public
as $$
declare
  v_rew record;
  v_is_bound boolean := false;
  v_existing_id bigint := null;
  v_existing_qty int := 0;
  v_next_slot smallint := null;
begin
  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
    return true;
  end if;

  for v_rew in
    select
      (e->>'item_id')::text as item_id,
      greatest(1, coalesce((e->>'qty')::int, 1)) as qty,
      coalesce((e->>'bound')::boolean, false) as is_bound
    from jsonb_array_elements(p_items) as e
  loop
    v_is_bound := (coalesce(p_is_gm, false) or v_rew.is_bound or v_rew.item_id = 'bound_abyss_crystal');
    v_existing_id := null;
    v_next_slot := null;

    select ci.id, ci.qty
      into v_existing_id, v_existing_qty
      from public.character_items ci
     where ci.character_id = p_char_id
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
                where ci2.character_id = p_char_id
                  and ci2.equipped = false
                  and ci2.bag_slot = s::smallint
             )
       order by s asc
       limit 1;

      if v_next_slot is null then
        raise exception 'WB_BAG_FULL';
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
        p_char_id,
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

  return true;
exception when others then
  if sqlerrm = 'WB_BAG_FULL' then
    return false;
  end if;
  raise;
end;
$$;

-- ----------------------------------------------------------------------------
-- 7) 내부 보조 함수: 가방/창고 권위 스냅샷 (클라이언트 즉시 동기화용)
-- ----------------------------------------------------------------------------
create or replace function public.world_boss_inventory_snapshot(
  p_char_id uuid,
  p_is_gm boolean default false
)
returns jsonb
language plpgsql
stable
set search_path = public
as $$
declare
  v_items jsonb := '[]'::jsonb;
  v_warehouse jsonb := '[]'::jsonb;
begin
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
               'bound', (ci.bound or coalesce(p_is_gm, false)),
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
   where ci.character_id = p_char_id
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
               'bound', (ci.bound or coalesce(p_is_gm, false)),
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
   where ci.character_id = p_char_id
     and ci.equipped = false
     and coalesce(ci.bag_slot, -1) >= 1000;

  return jsonb_build_object('items', v_items, 'warehouse', v_warehouse);
end;
$$;

-- ----------------------------------------------------------------------------
-- 8) 신규 서버 권위 RPC: public.api_world_boss_status(text)
--    - 무잠금 읽기 전용: 현재 강림 창·공유 체력풀·내 기여·상위 10위·직전 창 정산 미리보기
-- ----------------------------------------------------------------------------
create or replace function public.api_world_boss_status(p_session_token text)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_token text := trim(coalesce(p_session_token, ''));
  v_token_hash text;
  v_now timestamptz := now();
  v_caller record;
  v_is_gm boolean := false;
  v_win bigint;
  v_boss_idx int;
  v_pool bigint;
  v_board jsonb;
  v_prog jsonb;
  v_my_cur_idx bigint := null;
  v_my_dmg bigint := 0;
  v_my_strikes int := 0;
  v_my_rank int := 0;
  v_prev_win bigint;
  v_prev_board jsonb := null;
  v_prev_boss int := 0;
  v_prev_pool bigint := 0;
  v_prev_dmg bigint := 0;
  v_prev_settled boolean := false;
  v_prev_claimable boolean := false;
  v_prev_preview jsonb := null;
  v_starts_ms bigint;
  v_ends_ms bigint;
  v_rem_sec int;
begin
  if v_token = '' then
    return jsonb_build_object('ok', false, 'code', 'INVALID_SESSION', 'error', '세션이 만료되었거나 유효하지 않습니다.');
  end if;

  v_token_hash := encode(extensions.digest(convert_to(v_token, 'UTF8'), 'sha256'), 'hex');

  select
    c.id,
    c.room_code,
    c.name,
    coalesce(c.is_gm, false) as is_gm,
    public.sanitize_world_boss_progress(c.world_boss) as world_boss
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

  v_is_gm := v_caller.is_gm;
  v_prog := v_caller.world_boss;

  v_win := floor(extract(epoch from v_now) / 7200)::bigint;
  v_boss_idx := (v_win % 4)::int;
  v_pool := public.world_boss_pool_hp(v_boss_idx);
  v_starts_ms := v_win * 7200 * 1000;
  v_ends_ms := (v_win + 1) * 7200 * 1000;
  v_rem_sec := greatest(0, ceil(((v_win + 1) * 7200) - extract(epoch from v_now))::int);

  v_board := public.world_boss_window_board(v_caller.room_code, v_win, 10);

  if jsonb_typeof(v_prog->'window_idx') = 'number' then
    v_my_cur_idx := (v_prog->>'window_idx')::bigint;
  end if;
  if v_my_cur_idx is not null and v_my_cur_idx = v_win then
    v_my_dmg := coalesce((v_prog->>'damage')::bigint, 0);
    v_my_strikes := coalesce((v_prog->>'strikes')::int, 0);
  end if;

  if not v_is_gm and v_my_dmg > 0 then
    select r.rn::int
      into v_my_rank
      from (
        select
          x.id,
          row_number() over (order by x.dmg desc, x.id asc) as rn
        from (
          select
            c.id,
            public.world_boss_slot_damage(c.world_boss, v_win) as dmg
          from public.characters c
          where c.room_code = v_caller.room_code
            and c.deleted_at is null
            and coalesce(c.is_gm, false) = false
            and c.world_boss <> '{}'::jsonb
        ) x
        where x.dmg > 0
      ) r
     where r.id = v_caller.id;
    v_my_rank := coalesce(v_my_rank, 0);
  end if;

  v_prev_win := v_win - 1;
  if v_prev_win >= 0 then
    v_prev_boss := (v_prev_win % 4)::int;
    v_prev_pool := public.world_boss_pool_hp(v_prev_boss);
    v_prev_board := public.world_boss_window_board(v_caller.room_code, v_prev_win, 3);
    v_prev_dmg := public.world_boss_slot_damage(v_prog, v_prev_win);

    if jsonb_typeof(v_prog->'window_idx') = 'number' and (v_prog->>'window_idx')::bigint = v_prev_win then
      v_prev_settled := coalesce((v_prog->>'settled')::boolean, false);
    elsif jsonb_typeof(v_prog->'prev_window_idx') = 'number' and (v_prog->>'prev_window_idx')::bigint = v_prev_win then
      v_prev_settled := coalesce((v_prog->>'prev_settled')::boolean, false);
    end if;

    v_prev_claimable := (not v_is_gm) and (v_prev_dmg > 0) and (not v_prev_settled);
    if v_prev_claimable then
      v_prev_preview := public.world_boss_compute_settlement(v_caller.room_code, v_prev_win, v_caller.id, v_prev_dmg);
    end if;
  end if;

  return jsonb_build_object(
    'ok', true,
    'server_time', v_now,
    'room_code', v_caller.room_code,
    'window', jsonb_build_object(
      'window_idx', v_win,
      'window_id', 'wb_' || v_win::text,
      'boss_idx', v_boss_idx,
      'boss_name', public.world_boss_boss_name(v_boss_idx),
      'starts_at_ms', v_starts_ms,
      'ends_at_ms', v_ends_ms,
      'remaining_sec', v_rem_sec,
      'pool_hp', v_pool,
      'pool_damage', coalesce((v_board->>'total_damage')::bigint, 0),
      'defeated', coalesce((v_board->>'total_damage')::bigint, 0) >= v_pool,
      'participants', coalesce((v_board->>'participants')::int, 0),
      'my_damage', v_my_dmg,
      'my_strikes', v_my_strikes,
      'strikes_left', greatest(0, 3 - v_my_strikes),
      'my_rank', v_my_rank
    ),
    'rankings', coalesce(v_board->'ranking', '[]'::jsonb),
    'previous', case
      when v_prev_board is null then null
      else jsonb_build_object(
        'window_idx', v_prev_win,
        'boss_idx', v_prev_boss,
        'boss_name', public.world_boss_boss_name(v_prev_boss),
        'pool_hp', v_prev_pool,
        'pool_damage', coalesce((v_prev_board->>'total_damage')::bigint, 0),
        'defeated', coalesce((v_prev_board->>'total_damage')::bigint, 0) >= v_prev_pool,
        'participants', coalesce((v_prev_board->>'participants')::int, 0),
        'my_damage', v_prev_dmg,
        'settled', v_prev_settled,
        'claimable', v_prev_claimable,
        'preview', v_prev_preview,
        'top', coalesce(v_prev_board->'ranking', '[]'::jsonb)
      )
    end,
    'world_boss', v_prog
  );
end;
$$;

-- ----------------------------------------------------------------------------
-- 9) 신규 서버 권위 RPC: public.api_world_boss_strike(text, bigint, integer)
--    - 강습 1회 결과(누적 피해량·소요 시간) 검증·보정·적립 및 즉시 참여 보상 원자 지급
--    - 창 전환 시 직전 창 정산을 자동 수령(가방 부족 시 수동 수령 대기로 유지)
-- ----------------------------------------------------------------------------
create or replace function public.api_world_boss_strike(
  p_session_token text,
  p_damage bigint,
  p_elapsed_ms integer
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
  v_elapsed int := coalesce(p_elapsed_ms, 0);
  v_raw_dmg bigint := greatest(0, coalesce(p_damage, 0));
  v_dps_x10 bigint := 0;
  v_max_dmg bigint := 0;
  v_dmg bigint := 0;
  v_clamped boolean := false;
  v_win bigint;
  v_boss_idx int;
  v_pool bigint;
  v_prog jsonb;
  v_cur_idx bigint := null;
  v_cur_dmg bigint := 0;
  v_cur_strikes int := 0;
  v_cur_settled boolean := false;
  v_prev_idx bigint := null;
  v_prev_dmg bigint := 0;
  v_prev_settled boolean := false;
  v_best bigint := 0;
  v_total_strikes int := 0;
  v_life bigint := 0;
  v_kills int := 0;
  v_top int := 0;
  v_is_first boolean := false;
  v_strike_cur bigint := 0;
  v_strike_items jsonb := '[]'::jsonb;
  v_items_skipped boolean := false;
  v_settle jsonb := null;
  v_settle_applied boolean := false;
  v_settle_pending boolean := false;
  v_settle_cur bigint := 0;
  v_board_before jsonb;
  v_total_before bigint := 0;
  v_total_after bigint := 0;
  v_defeated_now boolean := false;
  v_new_cur bigint := 0;
  v_new_prog jsonb;
  v_notice_msg text := null;
  v_snapshot jsonb;
begin
  if v_token = '' then
    return jsonb_build_object('ok', false, 'code', 'INVALID_SESSION', 'error', '세션이 만료되었거나 유효하지 않습니다.');
  end if;

  if v_elapsed < 3000 or v_elapsed > 128000 then
    return jsonb_build_object(
      'ok', false,
      'code', 'INVALID_STRIKE_TIME',
      'error', '유효하지 않은 강습 기록이거나 제한시간을 초과했습니다.'
    );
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
    return jsonb_build_object('ok', false, 'code', 'INVALID_SESSION', 'error', '캐릭터 정보를 찾을 수 없습니다.');
  end if;

  v_is_gm := coalesce(v_char.is_gm, false);

  if v_char.level < 50 then
    return jsonb_build_object(
      'ok', false,
      'code', 'LEVEL_TOO_LOW',
      'required_level', 50,
      'current_level', v_char.level,
      'error', '월드 보스 강습은 Lv.50 이상 영웅부터 정산할 수 있습니다.'
    );
  end if;

  v_win := floor(extract(epoch from v_now) / 7200)::bigint;
  v_boss_idx := (v_win % 4)::int;
  v_pool := public.world_boss_pool_hp(v_boss_idx);

  v_prog := public.sanitize_world_boss_progress(v_char.world_boss);
  if jsonb_typeof(v_prog->'window_idx') = 'number' then
    v_cur_idx := (v_prog->>'window_idx')::bigint;
  end if;
  v_cur_dmg := coalesce((v_prog->>'damage')::bigint, 0);
  v_cur_strikes := coalesce((v_prog->>'strikes')::int, 0);
  v_cur_settled := coalesce((v_prog->>'settled')::boolean, false);
  if jsonb_typeof(v_prog->'prev_window_idx') = 'number' then
    v_prev_idx := (v_prog->>'prev_window_idx')::bigint;
  end if;
  v_prev_dmg := coalesce((v_prog->>'prev_damage')::bigint, 0);
  v_prev_settled := coalesce((v_prog->>'prev_settled')::boolean, false);
  v_best := coalesce((v_prog->>'best_strike')::bigint, 0);
  v_total_strikes := coalesce((v_prog->>'total_strikes')::int, 0);
  v_life := coalesce((v_prog->>'lifetime_damage')::bigint, 0);
  v_kills := coalesce((v_prog->>'kills')::int, 0);
  v_top := coalesce((v_prog->>'top_ranks')::int, 0);

  if v_cur_idx is not null and v_cur_idx = v_win and v_cur_strikes >= 3 then
    return jsonb_build_object(
      'ok', false,
      'code', 'STRIKES_EXHAUSTED',
      'window_idx', v_win,
      'error', '이번 강림 창의 강습 횟수(3회)를 모두 사용했습니다. 다음 강림을 기다려 주세요.'
    );
  end if;

  perform 1
    from public.character_items ci
   where ci.character_id = v_char.id
   order by ci.id asc
     for update;

  -- 서버 권위 피해 상한 보정 (전투력 × 0.3 DPS, 최저 1,500 DPS, 체력바 400,000 상한)
  v_dps_x10 := greatest(15000::bigint, (greatest(0, coalesce(v_char.power_score, 0))::bigint * 3));
  v_max_dmg := least(400000::bigint, (v_dps_x10 * v_elapsed::bigint) / 10000);
  v_dmg := least(v_raw_dmg, v_max_dmg);
  v_clamped := v_raw_dmg > v_max_dmg;

  -- 창 전환: 직전 창 슬롯 이월 및 자동 정산(가방 부족 시 수동 수령 대기)
  if v_cur_idx is null or v_cur_idx <> v_win then
    if v_cur_idx is not null then
      if v_cur_idx = v_win - 1 and not v_cur_settled and v_cur_dmg > 0 and not v_is_gm then
        v_settle := public.world_boss_compute_settlement(v_char.room_code, v_cur_idx, v_char.id, v_cur_dmg);
        if coalesce((v_settle->>'eligible')::boolean, false) then
          if public.world_boss_grant_items(v_char.id, v_settle->'reward_items', false) then
            v_settle_cur := coalesce((v_settle->>'reward_cur')::bigint, 0);
            v_settle_applied := true;
            v_cur_settled := true;
            if coalesce((v_settle->>'defeated')::boolean, false) then
              v_kills := least(999999, v_kills + 1);
            end if;
            if coalesce((v_settle->>'rank')::int, 0) between 1 and 3 then
              v_top := least(999999, v_top + 1);
            end if;
          else
            v_settle_pending := true;
          end if;
        else
          v_cur_settled := true;
        end if;
      elsif v_cur_idx < v_win - 1 then
        v_cur_settled := true;
      elsif v_is_gm or v_cur_dmg <= 0 then
        v_cur_settled := true;
      end if;

      v_prev_idx := v_cur_idx;
      v_prev_dmg := v_cur_dmg;
      v_prev_settled := v_cur_settled;
    end if;

    v_cur_idx := v_win;
    v_cur_dmg := 0;
    v_cur_strikes := 0;
    v_cur_settled := false;
  end if;

  v_is_first := (v_cur_strikes = 0);

  -- 즉시 참여 보상: 피해량 12.0% 뎅 (2,500 ~ 60,000), 첫 강습 귀속 결정 2개, 체력바 50% 이상 강타 시 뼈 파편 1개
  if v_dmg >= 1000 then
    v_strike_cur := greatest(2500::bigint, least(60000::bigint, (v_dmg * 120) / 1000));
    if v_is_first then
      v_strike_items := v_strike_items || jsonb_build_array(
        jsonb_build_object('item_id', 'bound_abyss_crystal', 'qty', 2, 'bound', true)
      );
    end if;
    if (v_dmg * 100) >= (400000::bigint * 50) then
      v_strike_items := v_strike_items || jsonb_build_array(
        jsonb_build_object('item_id', 'abyssal_bone_shard', 'qty', 1, 'bound', false)
      );
    end if;
  end if;

  if jsonb_array_length(v_strike_items) > 0 then
    if not public.world_boss_grant_items(v_char.id, v_strike_items, v_is_gm) then
      v_items_skipped := true;
      v_strike_items := '[]'::jsonb;
    end if;
  end if;

  v_board_before := public.world_boss_window_board(v_char.room_code, v_win, 1);
  v_total_before := coalesce((v_board_before->>'total_damage')::bigint, 0);
  if not v_is_gm then
    v_total_after := v_total_before + v_dmg;
  else
    v_total_after := v_total_before;
  end if;
  v_defeated_now := (not v_is_gm) and v_dmg > 0 and v_total_before < v_pool and v_total_after >= v_pool;

  v_cur_dmg := least(999999999::bigint, v_cur_dmg + v_dmg);
  v_cur_strikes := least(9, v_cur_strikes + 1);
  v_best := greatest(v_best, v_dmg);
  v_total_strikes := least(9999999, v_total_strikes + 1);
  v_life := least(9000000000000::bigint, v_life + v_dmg);

  v_new_prog := jsonb_build_object(
    'window_idx', v_cur_idx,
    'damage', v_cur_dmg,
    'strikes', v_cur_strikes,
    'settled', v_cur_settled,
    'best_strike', v_best,
    'prev_window_idx', v_prev_idx,
    'prev_damage', v_prev_dmg,
    'prev_settled', v_prev_settled,
    'total_strikes', v_total_strikes,
    'lifetime_damage', v_life,
    'kills', v_kills,
    'top_ranks', v_top
  );
  v_new_prog := public.sanitize_world_boss_progress(v_new_prog);

  v_new_cur := least(999999999::bigint, v_char.cur + v_strike_cur + v_settle_cur);

  update public.characters
     set cur = v_new_cur,
         world_boss = v_new_prog,
         updated_at = v_now
   where id = v_char.id;

  if v_defeated_now then
    v_notice_msg := left(
      '🐉 월드 보스 [' || public.world_boss_boss_name(v_boss_idx) || '] 격파! 마지막 일격: ' || v_char.name,
      60
    );
    insert into public.notices (room_code, character_id, name_snapshot, tone, message)
    values (v_char.room_code, v_char.id, v_char.name, 'gold', v_notice_msg);
  end if;

  if v_clamped or v_strike_cur + v_settle_cur >= 100000 then
    insert into public.audit_log (rpc_name, actor_character_id, payload, ok)
    values (
      'api_world_boss_strike',
      v_char.id,
      jsonb_build_object(
        'window_idx', v_win,
        'boss_idx', v_boss_idx,
        'raw_damage', v_raw_dmg,
        'damage', v_dmg,
        'max_damage', v_max_dmg,
        'clamped', v_clamped,
        'elapsed_ms', v_elapsed,
        'reward_cur', v_strike_cur,
        'settle_cur', v_settle_cur,
        'settle_applied', v_settle_applied
      ),
      true
    );
  end if;

  v_snapshot := public.world_boss_inventory_snapshot(v_char.id, v_is_gm);

  return jsonb_build_object(
    'ok', true,
    'server_time', v_now,
    'window_idx', v_win,
    'boss_idx', v_boss_idx,
    'boss_name', public.world_boss_boss_name(v_boss_idx),
    'raw_damage', v_raw_dmg,
    'damage', v_dmg,
    'max_damage', v_max_dmg,
    'clamped', v_clamped,
    'elapsed_ms', v_elapsed,
    'first_strike_of_window', v_is_first,
    'my_damage', v_cur_dmg,
    'my_strikes', v_cur_strikes,
    'strikes_left', greatest(0, 3 - v_cur_strikes),
    'best_strike', v_best,
    'pool_hp', v_pool,
    'pool_damage', v_total_after,
    'defeated', v_total_after >= v_pool,
    'defeated_now', v_defeated_now,
    'reward_cur', v_strike_cur,
    'reward_items', v_strike_items,
    'items_skipped', v_items_skipped,
    'auto_settlement', case
      when v_settle is null then null
      else jsonb_build_object(
        'applied', v_settle_applied,
        'pending', v_settle_pending,
        'window_idx', v_settle->'window_idx',
        'boss_idx', v_settle->'boss_idx',
        'defeated', v_settle->'defeated',
        'rank', v_settle->'rank',
        'reward_cur', case when v_settle_applied then v_settle->'reward_cur' else to_jsonb(0) end,
        'reward_items', case when v_settle_applied then v_settle->'reward_items' else '[]'::jsonb end
      )
    end,
    'cur', v_new_cur,
    'world_boss', v_new_prog,
    'items', v_snapshot->'items',
    'warehouse', v_snapshot->'warehouse'
  );
end;
$$;

-- ----------------------------------------------------------------------------
-- 10) 신규 서버 권위 RPC: public.api_world_boss_claim(text)
--     - 종료된 직전 창(2시간 수령 기한) 격파 보너스·피해 순위 보너스 정산 수령
-- ----------------------------------------------------------------------------
create or replace function public.api_world_boss_claim(p_session_token text)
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
  v_win bigint;
  v_target bigint;
  v_prog jsonb;
  v_cur_idx bigint := null;
  v_cur_dmg bigint := 0;
  v_cur_settled boolean := false;
  v_prev_idx bigint := null;
  v_prev_dmg bigint := 0;
  v_prev_settled boolean := false;
  v_slot text := null;
  v_slot_dmg bigint := 0;
  v_settle jsonb;
  v_reward_cur bigint := 0;
  v_kills int := 0;
  v_top int := 0;
  v_new_cur bigint := 0;
  v_new_prog jsonb;
  v_snapshot jsonb;
begin
  if v_token = '' then
    return jsonb_build_object('ok', false, 'code', 'INVALID_SESSION', 'error', '세션이 만료되었거나 유효하지 않습니다.');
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
    return jsonb_build_object('ok', false, 'code', 'INVALID_SESSION', 'error', '캐릭터 정보를 찾을 수 없습니다.');
  end if;

  v_is_gm := coalesce(v_char.is_gm, false);
  v_win := floor(extract(epoch from v_now) / 7200)::bigint;
  v_target := v_win - 1;

  if v_target < 0 then
    return jsonb_build_object('ok', false, 'code', 'NOTHING_TO_CLAIM', 'error', '수령할 월드 보스 정산이 없습니다.');
  end if;

  v_prog := public.sanitize_world_boss_progress(v_char.world_boss);
  if jsonb_typeof(v_prog->'window_idx') = 'number' then
    v_cur_idx := (v_prog->>'window_idx')::bigint;
  end if;
  v_cur_dmg := coalesce((v_prog->>'damage')::bigint, 0);
  v_cur_settled := coalesce((v_prog->>'settled')::boolean, false);
  if jsonb_typeof(v_prog->'prev_window_idx') = 'number' then
    v_prev_idx := (v_prog->>'prev_window_idx')::bigint;
  end if;
  v_prev_dmg := coalesce((v_prog->>'prev_damage')::bigint, 0);
  v_prev_settled := coalesce((v_prog->>'prev_settled')::boolean, false);
  v_kills := coalesce((v_prog->>'kills')::int, 0);
  v_top := coalesce((v_prog->>'top_ranks')::int, 0);

  if v_cur_idx is not null and v_cur_idx = v_target and not v_cur_settled and v_cur_dmg > 0 then
    v_slot := 'cur';
    v_slot_dmg := v_cur_dmg;
  elsif v_prev_idx is not null and v_prev_idx = v_target and not v_prev_settled and v_prev_dmg > 0 then
    v_slot := 'prev';
    v_slot_dmg := v_prev_dmg;
  end if;

  if v_slot is null then
    return jsonb_build_object(
      'ok', false,
      'code', 'NOTHING_TO_CLAIM',
      'error', '수령할 월드 보스 정산이 없습니다. (종료 후 2시간 이내 · 1회 한정)'
    );
  end if;

  perform 1
    from public.character_items ci
   where ci.character_id = v_char.id
   order by ci.id asc
     for update;

  if v_is_gm then
    v_settle := jsonb_build_object(
      'window_idx', v_target,
      'boss_idx', (v_target % 4)::int,
      'pool_hp', public.world_boss_pool_hp((v_target % 4)::int),
      'pool_damage', 0,
      'defeated', false,
      'eligible', false,
      'rank', 0,
      'rank_tier', null,
      'damage', v_slot_dmg,
      'reward_cur', 0,
      'reward_items', '[]'::jsonb
    );
  else
    v_settle := public.world_boss_compute_settlement(v_char.room_code, v_target, v_char.id, v_slot_dmg);
  end if;

  if coalesce((v_settle->>'eligible')::boolean, false) then
    if not public.world_boss_grant_items(v_char.id, v_settle->'reward_items', false) then
      return jsonb_build_object(
        'ok', false,
        'code', 'BAG_FULL',
        'error', '소모품·재료 가방(50칸)에 빈 공간이 없어 월드 보스 정산 보상을 수령할 수 없습니다.'
      );
    end if;
    v_reward_cur := coalesce((v_settle->>'reward_cur')::bigint, 0);
    if coalesce((v_settle->>'defeated')::boolean, false) then
      v_kills := least(999999, v_kills + 1);
    end if;
    if coalesce((v_settle->>'rank')::int, 0) between 1 and 3 then
      v_top := least(999999, v_top + 1);
    end if;
  end if;

  if v_slot = 'cur' then
    v_cur_settled := true;
  else
    v_prev_settled := true;
  end if;

  v_new_prog := public.sanitize_world_boss_progress(
    jsonb_build_object(
      'window_idx', v_cur_idx,
      'damage', v_cur_dmg,
      'strikes', coalesce((v_prog->>'strikes')::int, 0),
      'settled', v_cur_settled,
      'best_strike', coalesce((v_prog->>'best_strike')::bigint, 0),
      'prev_window_idx', v_prev_idx,
      'prev_damage', v_prev_dmg,
      'prev_settled', v_prev_settled,
      'total_strikes', coalesce((v_prog->>'total_strikes')::int, 0),
      'lifetime_damage', coalesce((v_prog->>'lifetime_damage')::bigint, 0),
      'kills', v_kills,
      'top_ranks', v_top
    )
  );

  v_new_cur := least(999999999::bigint, v_char.cur + v_reward_cur);

  update public.characters
     set cur = v_new_cur,
         world_boss = v_new_prog,
         updated_at = v_now
   where id = v_char.id;

  if v_reward_cur >= 100000 then
    insert into public.audit_log (rpc_name, actor_character_id, payload, ok)
    values (
      'api_world_boss_claim',
      v_char.id,
      jsonb_build_object(
        'window_idx', v_target,
        'boss_idx', v_settle->'boss_idx',
        'damage', v_slot_dmg,
        'rank', v_settle->'rank',
        'defeated', v_settle->'defeated',
        'reward_cur', v_reward_cur,
        'reward_items', v_settle->'reward_items'
      ),
      true
    );
  end if;

  v_snapshot := public.world_boss_inventory_snapshot(v_char.id, v_is_gm);

  return jsonb_build_object(
    'ok', true,
    'server_time', v_now,
    'window_idx', v_target,
    'boss_idx', v_settle->'boss_idx',
    'boss_name', public.world_boss_boss_name(coalesce((v_settle->>'boss_idx')::int, 0)),
    'damage', v_slot_dmg,
    'pool_hp', v_settle->'pool_hp',
    'pool_damage', v_settle->'pool_damage',
    'defeated', coalesce((v_settle->>'defeated')::boolean, false),
    'eligible', coalesce((v_settle->>'eligible')::boolean, false),
    'rank', coalesce((v_settle->>'rank')::int, 0),
    'rank_tier', v_settle->'rank_tier',
    'reward_cur', v_reward_cur,
    'reward_items', case
      when coalesce((v_settle->>'eligible')::boolean, false) then v_settle->'reward_items'
      else '[]'::jsonb
    end,
    'cur', v_new_cur,
    'world_boss', v_new_prog,
    'items', v_snapshot->'items',
    'warehouse', v_snapshot->'warehouse'
  );
end;
$$;

-- ----------------------------------------------------------------------------
-- 11) RPC: public.api_health() — C36 본문 100% 보존 + C37 월드 보스 메타 반영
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
    'schema_version', '20270102130000_phase_c37_world_boss_void_invasion',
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
  ) || jsonb_build_object(
    'world_boss_enabled', true,
    'world_boss_window_sec', 7200,
    'world_boss_boss_count', 4,
    'world_boss_strikes_per_window', 3,
    'world_boss_strike_sec', 120
  );
end;
$$;

-- ----------------------------------------------------------------------------
-- 12) 실행 권한 명시적 회수·부여 및 PostgREST 스키마 캐시 리로드
-- ----------------------------------------------------------------------------
revoke all on function public.sanitize_world_boss_progress(jsonb) from public, anon, authenticated;
revoke all on function public.world_boss_slot_damage(jsonb, bigint) from public, anon, authenticated;
revoke all on function public.world_boss_pool_hp(integer) from public, anon, authenticated;
revoke all on function public.world_boss_boss_name(integer) from public, anon, authenticated;
revoke all on function public.world_boss_window_board(text, bigint, integer) from public, anon, authenticated;
revoke all on function public.world_boss_compute_settlement(text, bigint, uuid, bigint) from public, anon, authenticated;
revoke all on function public.world_boss_grant_items(uuid, jsonb, boolean) from public, anon, authenticated;
revoke all on function public.world_boss_inventory_snapshot(uuid, boolean) from public, anon, authenticated;

revoke all on function public.api_world_boss_status(text) from public;
revoke all on function public.api_world_boss_strike(text, bigint, integer) from public;
revoke all on function public.api_world_boss_claim(text) from public;
revoke all on function public.api_health() from public;

grant execute on function public.api_world_boss_status(text) to anon, authenticated;
grant execute on function public.api_world_boss_strike(text, bigint, integer) to anon, authenticated;
grant execute on function public.api_world_boss_claim(text) to anon, authenticated;
grant execute on function public.api_health() to anon, authenticated;

notify pgrst, 'reload schema';
