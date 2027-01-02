-- ============================================================================
-- 20270102140000_phase_c38_sanctuary_defense_undercroft.sql
-- 발트라 연대기 Phase C38: 5번 엔드컨텐츠 — 결의단 성소 방어전 & 성소 지하 비밀 던전
-- - 재실행 가능한 100% 멱등(Idempotent) SQL (2회 연속 실행 시 오류 0건)
-- - 신규 테이블 추가 0건 (코어 16 / 물리 19 테이블 상한 고정)
-- - public.characters.sanctuary_siege JSONB 단일 컬럼 멱등 확장
--   * 결의단 공유 방벽 체력풀은 별도 테이블 없이 동일 결의단(같은 room_code) 단원들의
--     창(window)별 sanctuary_siege.{def|prev} 슬롯 피해 합계로 권위 산출 (GM 9중 격리: 합계·순위·정산 전부 제외)
-- - 대상: 결의의 성소를 점령 중인 결의단(guilds.sanctuary_holder_until > now()) 단원 전용 (Lv.48+)
-- - 성소 방어전: 1시간 UTC 습격 창 × 3종 습격대장 순환, 창당 2회 90초 강습, 방벽 풀 400k/450k/500k
-- - 지하 비밀 던전: UTC 일 단위 1~3층 순차 격파(일 1회) + 열쇠 소모형 4층 심층 통치자
-- - 신규 서버 권위 RPC 3종:
--     1) public.api_sanctuary_siege_status(text)
--     2) public.api_sanctuary_siege_strike(text, text, integer, bigint, integer)
--     3) public.api_sanctuary_siege_claim(text)
-- - 내부 보조 함수 (anon/authenticated 실행 권한 회수):
--     siege_clamp_num, sanitize_sanctuary_siege, siege_slot_damage, siege_pool_hp, siege_raider_name,
--     siege_raider_items, siege_floor_hp, siege_floor_time_sec, siege_floor_cronia, siege_floor_items,
--     siege_floor_name, sanctuary_siege_board, sanctuary_siege_rank, sanctuary_siege_settlement
--   (가방 적재/스냅샷은 C37 world_boss_grant_items / world_boss_inventory_snapshot 재사용)
-- - 기존 RPC 1종 C37 최신 본문 100% 보존 증분 확장: api_health
-- - 모든 SECURITY DEFINER 함수는 SET search_path = public, extensions 고정
-- - GOWON 공유 프로젝트 내 타 앱 보호 테이블(8종)은 절대 건드리지 않음:
--   gowon_accounts, gowon_rankings, gowon_lounge_chats, gowon_monthly_entries,
--   gowon_monthly_claims, gowon_attendance_claims, user_coupons, eosa_players
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1) public.characters 에 sanctuary_siege JSONB 컬럼 멱등 확장
-- ----------------------------------------------------------------------------
alter table public.characters
  add column if not exists sanctuary_siege jsonb not null default '{}'::jsonb;

comment on column public.characters.sanctuary_siege is
  'Phase C38: 성소 방어전/지하 비밀 던전 진행 상태(def_window_idx/def_guild/def_damage/def_strikes/def_settled 현재 창 슬롯, prev_* 직전 창 슬롯, uc_day/uc_mask 지하 일일 격파 마스크, keys 지하 묘실 열쇠, best_strike, total_strikes, lifetime_damage, defenses_won, mvps, clears, deep_clears)';

-- ----------------------------------------------------------------------------
-- 2) 내부 보조 함수: 수치 정규화 / 진행 상태 정규화
-- ----------------------------------------------------------------------------
create or replace function public.siege_clamp_num(
  p_src jsonb,
  p_key text,
  p_alt text,
  p_lo bigint,
  p_hi bigint
)
returns bigint
language plpgsql
immutable
set search_path = public
as $$
begin
  if jsonb_typeof(p_src -> p_key) = 'number' then
    return greatest(p_lo, least(p_hi, floor((p_src ->> p_key)::numeric)::bigint));
  elsif p_alt is not null and jsonb_typeof(p_src -> p_alt) = 'number' then
    return greatest(p_lo, least(p_hi, floor((p_src ->> p_alt)::numeric)::bigint));
  end if;
  return null;
exception when others then
  return null;
end;
$$;

create or replace function public.sanitize_sanctuary_siege(p_raw jsonb)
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
  v_win bigint := public.siege_clamp_num(v_src, 'def_window_idx', 'defWindowIdx', 0, 99999999);
  v_prev bigint := public.siege_clamp_num(v_src, 'prev_window_idx', 'prevWindowIdx', 0, 99999999);
  v_day bigint := public.siege_clamp_num(v_src, 'uc_day', 'ucDay', 0, 99999999);
  v_guild text := null;
  v_prev_guild text := null;
  v_tmp text;
begin
  if v_win is not null then
    v_tmp := lower(coalesce(v_src ->> 'def_guild', v_src ->> 'defGuild', ''));
    if v_tmp ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
      v_guild := v_tmp;
    end if;
  end if;
  if v_prev is not null then
    v_tmp := lower(coalesce(v_src ->> 'prev_guild', v_src ->> 'prevGuild', ''));
    if v_tmp ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
      v_prev_guild := v_tmp;
    end if;
  end if;

  return jsonb_build_object(
    'def_window_idx', v_win,
    'def_guild', v_guild,
    'def_damage', case when v_win is null then 0
      else coalesce(public.siege_clamp_num(v_src, 'def_damage', 'defDamage', 0, 999999999), 0) end,
    'def_strikes', case when v_win is null then 0
      else coalesce(public.siege_clamp_num(v_src, 'def_strikes', 'defStrikes', 0, 9), 0) end,
    'def_settled', case when v_win is null then false
      else coalesce((v_src -> 'def_settled' = 'true'::jsonb) or (v_src -> 'defSettled' = 'true'::jsonb), false) end,
    'prev_window_idx', v_prev,
    'prev_guild', v_prev_guild,
    'prev_damage', case when v_prev is null then 0
      else coalesce(public.siege_clamp_num(v_src, 'prev_damage', 'prevDamage', 0, 999999999), 0) end,
    'prev_settled', case when v_prev is null then false
      else coalesce((v_src -> 'prev_settled' = 'true'::jsonb) or (v_src -> 'prevSettled' = 'true'::jsonb), false) end,
    'uc_day', v_day,
    'uc_mask', case when v_day is null then 0
      else coalesce(public.siege_clamp_num(v_src, 'uc_mask', 'ucMask', 0, 7), 0) end,
    'keys', coalesce(public.siege_clamp_num(v_src, 'keys', null, 0, 3), 0),
    'best_strike', coalesce(public.siege_clamp_num(v_src, 'best_strike', 'bestStrike', 0, 150000), 0),
    'total_strikes', coalesce(public.siege_clamp_num(v_src, 'total_strikes', 'totalStrikes', 0, 9999999), 0),
    'lifetime_damage', coalesce(public.siege_clamp_num(v_src, 'lifetime_damage', 'lifetimeDamage', 0, 9000000000000), 0),
    'defenses_won', coalesce(public.siege_clamp_num(v_src, 'defenses_won', 'defensesWon', 0, 999999), 0),
    'mvps', coalesce(public.siege_clamp_num(v_src, 'mvps', null, 0, 999999), 0),
    'clears', coalesce(public.siege_clamp_num(v_src, 'clears', null, 0, 9999999), 0),
    'deep_clears', coalesce(public.siege_clamp_num(v_src, 'deep_clears', 'deepClears', 0, 9999999), 0)
  );
exception when others then
  return jsonb_build_object(
    'def_window_idx', null, 'def_guild', null, 'def_damage', 0, 'def_strikes', 0, 'def_settled', false,
    'prev_window_idx', null, 'prev_guild', null, 'prev_damage', 0, 'prev_settled', false,
    'uc_day', null, 'uc_mask', 0, 'keys', 0, 'best_strike', 0, 'total_strikes', 0,
    'lifetime_damage', 0, 'defenses_won', 0, 'mvps', 0, 'clears', 0, 'deep_clears', 0
  );
end;
$$;

-- ----------------------------------------------------------------------------
-- 3) 내부 보조 함수: 창·결의단별 슬롯 피해 / 습격대장·지하 층 카탈로그 (JS sanctuaryDefense.js 와 1:1)
-- ----------------------------------------------------------------------------
create or replace function public.siege_slot_damage(p_siege jsonb, p_window bigint, p_guild text)
returns bigint
language plpgsql
immutable
set search_path = public
as $$
declare
  v_src jsonb := case
    when p_siege is not null and jsonb_typeof(p_siege) = 'object' then p_siege
    else '{}'::jsonb
  end;
begin
  if p_window is null or p_guild is null then
    return 0;
  end if;
  if jsonb_typeof(v_src -> 'def_window_idx') = 'number'
     and jsonb_typeof(v_src -> 'def_damage') = 'number'
     and floor((v_src ->> 'def_window_idx')::numeric)::bigint = p_window
     and (v_src ->> 'def_guild') = p_guild then
    return greatest(0, least(999999999, floor((v_src ->> 'def_damage')::numeric)::bigint));
  end if;
  if jsonb_typeof(v_src -> 'prev_window_idx') = 'number'
     and jsonb_typeof(v_src -> 'prev_damage') = 'number'
     and floor((v_src ->> 'prev_window_idx')::numeric)::bigint = p_window
     and (v_src ->> 'prev_guild') = p_guild then
    return greatest(0, least(999999999, floor((v_src ->> 'prev_damage')::numeric)::bigint));
  end if;
  return 0;
exception when others then
  return 0;
end;
$$;

create or replace function public.siege_pool_hp(p_raider_idx integer)
returns bigint
language sql
immutable
set search_path = public
as $$
  select case coalesce(p_raider_idx, 0)
    when 1 then 450000::bigint
    when 2 then 500000::bigint
    else 400000::bigint
  end;
$$;

create or replace function public.siege_raider_name(p_raider_idx integer)
returns text
language sql
immutable
set search_path = public
as $$
  select case coalesce(p_raider_idx, 0)
    when 1 then '공허 심문관 네카르'
    when 2 then '흑린 선봉장 그라브'
    else '타락한 성물 수호자 아르콘'
  end;
$$;

create or replace function public.siege_raider_items(p_raider_idx integer)
returns jsonb
language sql
immutable
set search_path = public
as $$
  select case coalesce(p_raider_idx, 0)
    when 1 then jsonb_build_array(
      jsonb_build_object('item_id', 'blessed_scroll', 'qty', 1, 'bound', false),
      jsonb_build_object('item_id', 'abyssal_bone_shard', 'qty', 3, 'bound', false)
    )
    when 2 then jsonb_build_array(
      jsonb_build_object('item_id', 'blessed_scroll', 'qty', 1, 'bound', false),
      jsonb_build_object('item_id', 'black_wyrm_scale', 'qty', 2, 'bound', false)
    )
    else jsonb_build_array(
      jsonb_build_object('item_id', 'blessed_scroll', 'qty', 1, 'bound', false),
      jsonb_build_object('item_id', 'star_iron', 'qty', 2, 'bound', false)
    )
  end;
$$;

create or replace function public.siege_floor_hp(p_floor integer)
returns bigint
language sql
immutable
set search_path = public
as $$
  select case coalesce(p_floor, 0)
    when 1 then 80000::bigint
    when 2 then 120000::bigint
    when 3 then 170000::bigint
    when 4 then 230000::bigint
    else 0::bigint
  end;
$$;

create or replace function public.siege_floor_time_sec(p_floor integer)
returns integer
language sql
immutable
set search_path = public
as $$
  select case coalesce(p_floor, 0)
    when 1 then 110
    when 2 then 120
    when 3 then 130
    when 4 then 140
    else 0
  end;
$$;

create or replace function public.siege_floor_cronia(p_floor integer)
returns bigint
language sql
immutable
set search_path = public
as $$
  select case coalesce(p_floor, 0)
    when 1 then 30000::bigint
    when 2 then 50000::bigint
    when 3 then 80000::bigint
    when 4 then 120000::bigint
    else 0::bigint
  end;
$$;

create or replace function public.siege_floor_items(p_floor integer)
returns jsonb
language sql
immutable
set search_path = public
as $$
  select case coalesce(p_floor, 0)
    when 1 then jsonb_build_array(
      jsonb_build_object('item_id', 'star_iron', 'qty', 2, 'bound', false)
    )
    when 2 then jsonb_build_array(
      jsonb_build_object('item_id', 'abyssal_bone_shard', 'qty', 2, 'bound', false)
    )
    when 3 then jsonb_build_array(
      jsonb_build_object('item_id', 'black_wyrm_scale', 'qty', 2, 'bound', false),
      jsonb_build_object('item_id', 'blessed_scroll', 'qty', 1, 'bound', false)
    )
    when 4 then jsonb_build_array(
      jsonb_build_object('item_id', 'archwyrm_flame_heart', 'qty', 1, 'bound', false),
      jsonb_build_object('item_id', 'arcane_leap_scroll', 'qty', 1, 'bound', false)
    )
    else '[]'::jsonb
  end;
$$;

create or replace function public.siege_floor_name(p_floor integer)
returns text
language sql
immutable
set search_path = public
as $$
  select case coalesce(p_floor, 0)
    when 1 then '지하 묘실 수문장 · 철갑 묘지기'
    when 2 then '지하 비전 사제장 · 납골 주술사'
    when 3 then '지하 납골당 감시자 · 모르가의 잔영'
    when 4 then '심층 통치자 · 원초 아르콘'
    else ''
  end;
$$;

-- ----------------------------------------------------------------------------
-- 4) 내부 보조 함수: 결의단 창별 방벽 피해 합계·참가자 수·상위 랭킹 (GM 제외, 무잠금 읽기)
-- ----------------------------------------------------------------------------
create or replace function public.sanctuary_siege_board(
  p_room_code text,
  p_guild uuid,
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
  if p_guild is null then
    return jsonb_build_object('total_damage', 0, 'participants', 0, 'ranking', '[]'::jsonb);
  end if;

  select coalesce(sum(t.dmg), 0)::bigint, count(*)::int
    into v_total, v_participants
    from (
      select public.siege_slot_damage(c.sanctuary_siege, p_window, p_guild::text) as dmg
        from public.characters c
       where c.room_code = p_room_code
         and c.deleted_at is null
         and coalesce(c.is_gm, false) = false
         and c.sanctuary_siege <> '{}'::jsonb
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
        x.id, x.name, x.class_id, x.level, x.dmg,
        row_number() over (order by x.dmg desc, x.id asc) as rn
      from (
        select
          c.id, c.name, c.class_id, c.level,
          public.siege_slot_damage(c.sanctuary_siege, p_window, p_guild::text) as dmg
        from public.characters c
        where c.room_code = p_room_code
          and c.deleted_at is null
          and coalesce(c.is_gm, false) = false
          and c.sanctuary_siege <> '{}'::jsonb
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

create or replace function public.sanctuary_siege_rank(
  p_room_code text,
  p_guild uuid,
  p_window bigint,
  p_char_id uuid
)
returns integer
language plpgsql
stable
set search_path = public
as $$
declare
  v_rank int := 0;
begin
  if p_guild is null then
    return 0;
  end if;
  select r.rn::int
    into v_rank
    from (
      select
        x.id,
        row_number() over (order by x.dmg desc, x.id asc) as rn
      from (
        select
          c.id,
          public.siege_slot_damage(c.sanctuary_siege, p_window, p_guild::text) as dmg
        from public.characters c
        where c.room_code = p_room_code
          and c.deleted_at is null
          and coalesce(c.is_gm, false) = false
          and c.sanctuary_siege <> '{}'::jsonb
      ) x
      where x.dmg > 0
    ) r
   where r.id = p_char_id;
  return coalesce(v_rank, 0);
end;
$$;

-- ----------------------------------------------------------------------------
-- 5) 내부 보조 함수: 방어전 창 종료 후 정산 보상 계산 (쓰기 0건)
--    - 방벽 풀 5% 미만 기여 시 보상 0
--    - 방어 성공: 성공 5만 뎅 + 습격대장 전리품 + 결의단 내 피해 순위 보너스 + 지하 묘실 열쇠 1개
--    - 방어 실패: 위로금 1만 뎅 (아이템·열쇠 없음)
-- ----------------------------------------------------------------------------
create or replace function public.sanctuary_siege_settlement(
  p_room_code text,
  p_guild uuid,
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
  v_raider int := (p_window % 3)::int;
  v_pool bigint := public.siege_pool_hp((p_window % 3)::int);
  v_board jsonb;
  v_total bigint := 0;
  v_success boolean := false;
  v_dmg bigint := greatest(0, coalesce(p_damage, 0));
  v_eligible boolean := false;
  v_rank int := 0;
  v_cur bigint := 0;
  v_keys int := 0;
  v_items jsonb := '[]'::jsonb;
  v_tier text := null;
begin
  v_board := public.sanctuary_siege_board(p_room_code, p_guild, p_window, 1);
  v_total := coalesce((v_board ->> 'total_damage')::bigint, 0);
  v_success := v_total >= v_pool;
  v_eligible := v_dmg > 0 and (v_dmg * 1000) >= (v_pool * 50);
  v_rank := public.sanctuary_siege_rank(p_room_code, p_guild, p_window, p_char_id);

  if v_eligible then
    if not v_success then
      v_cur := 10000;
    else
      v_cur := 50000;
      v_keys := 1;
      v_items := public.siege_raider_items(v_raider);
      if v_rank = 1 then
        v_tier := 'mvp';
        v_cur := v_cur + 40000;
        v_items := v_items || jsonb_build_array(
          jsonb_build_object('item_id', 'arcane_leap_scroll', 'qty', 1, 'bound', false)
        );
      elsif v_rank between 2 and 3 then
        v_tier := 'top3';
        v_cur := v_cur + 15000;
      end if;
    end if;
  end if;

  return jsonb_build_object(
    'window_idx', p_window,
    'raider_idx', v_raider,
    'raider_name', public.siege_raider_name(v_raider),
    'pool_hp', v_pool,
    'pool_damage', v_total,
    'participants', coalesce((v_board ->> 'participants')::int, 0),
    'success', v_success,
    'eligible', v_eligible,
    'damage', v_dmg,
    'rank', v_rank,
    'rank_tier', v_tier,
    'reward_cur', v_cur,
    'reward_items', v_items,
    'reward_keys', v_keys
  );
end;
$$;

-- ----------------------------------------------------------------------------
-- 6) 신규 서버 권위 RPC: public.api_sanctuary_siege_status(text)
--    - 무잠금 읽기 전용: 내 결의단 점령 상태·방어전 현재 창·방벽 풀·내 기여·랭킹·직전 창 정산 미리보기·지하 던전 현황
-- ----------------------------------------------------------------------------
create or replace function public.api_sanctuary_siege_status(p_session_token text)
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
  v_guild record;
  v_has_guild boolean := false;
  v_is_holder boolean := false;
  v_win bigint;
  v_raider int;
  v_pool bigint;
  v_board jsonb;
  v_prog jsonb;
  v_my_dmg bigint := 0;
  v_my_strikes int := 0;
  v_my_rank int := 0;
  v_prev_win bigint;
  v_prev_raider int := 0;
  v_prev_board jsonb := null;
  v_prev_dmg bigint := 0;
  v_prev_settled boolean := false;
  v_prev_claimable boolean := false;
  v_prev_preview jsonb := null;
  v_prev_guild text := null;
  v_day bigint;
  v_uc_mask int := 0;
  v_guild_id uuid := null;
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
    public.sanitize_sanctuary_siege(c.sanctuary_siege) as siege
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

  v_prog := v_caller.siege;

  select g.id, g.name, g.sanctuary_holder_until
    into v_guild
    from public.guild_members gm
    join public.guilds g on g.id = gm.guild_id
   where gm.character_id = v_caller.id
   limit 1;
  v_has_guild := found;
  if v_has_guild then
    v_guild_id := v_guild.id;
    v_is_holder := (not v_caller.is_gm)
      and v_guild.sanctuary_holder_until is not null
      and v_guild.sanctuary_holder_until > v_now;
  end if;

  v_win := floor(extract(epoch from v_now) / 3600)::bigint;
  v_raider := (v_win % 3)::int;
  v_pool := public.siege_pool_hp(v_raider);
  v_day := floor(extract(epoch from v_now) / 86400)::bigint;

  if v_guild_id is not null then
    v_board := public.sanctuary_siege_board(v_caller.room_code, v_guild_id, v_win, 10);
    v_my_dmg := public.siege_slot_damage(v_prog, v_win, v_guild_id::text);
    if jsonb_typeof(v_prog -> 'def_window_idx') = 'number'
       and (v_prog ->> 'def_window_idx')::bigint = v_win then
      v_my_strikes := coalesce((v_prog ->> 'def_strikes')::int, 0);
    end if;
    if v_my_dmg > 0 then
      v_my_rank := public.sanctuary_siege_rank(v_caller.room_code, v_guild_id, v_win, v_caller.id);
    end if;

    v_prev_win := v_win - 1;
    if v_prev_win >= 0 and not v_caller.is_gm then
      v_prev_raider := (v_prev_win % 3)::int;
      v_prev_board := public.sanctuary_siege_board(v_caller.room_code, v_guild_id, v_prev_win, 1);
      v_prev_dmg := public.siege_slot_damage(v_prog, v_prev_win, v_guild_id::text);
      if jsonb_typeof(v_prog -> 'def_window_idx') = 'number'
         and (v_prog ->> 'def_window_idx')::bigint = v_prev_win then
        v_prev_settled := coalesce((v_prog ->> 'def_settled')::boolean, false);
        v_prev_guild := v_prog ->> 'def_guild';
      elsif jsonb_typeof(v_prog -> 'prev_window_idx') = 'number'
         and (v_prog ->> 'prev_window_idx')::bigint = v_prev_win then
        v_prev_settled := coalesce((v_prog ->> 'prev_settled')::boolean, false);
        v_prev_guild := v_prog ->> 'prev_guild';
      end if;
      v_prev_claimable := v_prev_dmg > 0 and not v_prev_settled;
      if v_prev_claimable then
        v_prev_preview := public.sanctuary_siege_settlement(
          v_caller.room_code, v_guild_id, v_prev_win, v_caller.id, v_prev_dmg
        );
      end if;
    end if;
  else
    v_board := jsonb_build_object('total_damage', 0, 'participants', 0, 'ranking', '[]'::jsonb);
  end if;

  if jsonb_typeof(v_prog -> 'uc_day') = 'number' and (v_prog ->> 'uc_day')::bigint = v_day then
    v_uc_mask := coalesce((v_prog ->> 'uc_mask')::int, 0);
  end if;

  return jsonb_build_object(
    'ok', true,
    'server_time', v_now,
    'room_code', v_caller.room_code,
    'guild', jsonb_build_object(
      'has_guild', v_has_guild,
      'guild_id', v_guild_id,
      'guild_name', case when v_has_guild then v_guild.name else null end,
      'is_holder', v_is_holder,
      'holder_until', case when v_has_guild then v_guild.sanctuary_holder_until else null end
    ),
    'window', jsonb_build_object(
      'window_idx', v_win,
      'window_id', 'sd_' || v_win::text,
      'raider_idx', v_raider,
      'raider_name', public.siege_raider_name(v_raider),
      'starts_at_ms', v_win * 3600 * 1000,
      'ends_at_ms', (v_win + 1) * 3600 * 1000,
      'remaining_sec', greatest(0, ceil(((v_win + 1) * 3600) - extract(epoch from v_now))::int),
      'pool_hp', v_pool,
      'pool_damage', coalesce((v_board ->> 'total_damage')::bigint, 0),
      'success', coalesce((v_board ->> 'total_damage')::bigint, 0) >= v_pool,
      'participants', coalesce((v_board ->> 'participants')::int, 0),
      'my_damage', v_my_dmg,
      'my_strikes', v_my_strikes,
      'strikes_left', greatest(0, 2 - v_my_strikes),
      'my_rank', v_my_rank
    ),
    'rankings', coalesce(v_board -> 'ranking', '[]'::jsonb),
    'previous', case
      when v_prev_board is null then null
      else jsonb_build_object(
        'window_idx', v_prev_win,
        'raider_idx', v_prev_raider,
        'raider_name', public.siege_raider_name(v_prev_raider),
        'pool_hp', public.siege_pool_hp(v_prev_raider),
        'pool_damage', coalesce((v_prev_board ->> 'total_damage')::bigint, 0),
        'success', coalesce((v_prev_board ->> 'total_damage')::bigint, 0) >= public.siege_pool_hp(v_prev_raider),
        'participants', coalesce((v_prev_board ->> 'participants')::int, 0),
        'my_damage', v_prev_dmg,
        'settled', v_prev_settled,
        'claimable', v_prev_claimable,
        'preview', v_prev_preview
      )
    end,
    'undercroft', jsonb_build_object(
      'day_idx', v_day,
      'mask', v_uc_mask,
      'keys', coalesce((v_prog ->> 'keys')::int, 0),
      'remaining_sec', greatest(0, ceil(((v_day + 1) * 86400) - extract(epoch from v_now))::int)
    ),
    'sanctuary_siege', v_prog
  );
end;
$$;

-- ----------------------------------------------------------------------------
-- 7) 신규 서버 권위 RPC: public.api_sanctuary_siege_strike(text, text, integer, bigint, integer)
--    - p_mode = 'defense'  : 방어전 강습 1회 결과(누적 피해·소요 시간) 검증·보정·적립 및 즉시 참여 보상
--    - p_mode = 'undercroft': 지하 던전 층 격파 검증(전투력 기반 피해 상한) 및 층 보상·열쇠 소모
-- ----------------------------------------------------------------------------
create or replace function public.api_sanctuary_siege_strike(
  p_session_token text,
  p_mode text,
  p_floor integer,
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
  v_mode text := lower(trim(coalesce(p_mode, '')));
  v_char_id uuid;
  v_char public.characters%rowtype;
  v_guild record;
  v_guild_id uuid := null;
  v_is_holder boolean := false;
  v_elapsed int := coalesce(p_elapsed_ms, 0);
  v_raw_dmg bigint := greatest(0, coalesce(p_damage, 0));
  v_dps_x10 bigint := 0;
  v_max_dmg bigint := 0;
  v_dmg bigint := 0;
  v_clamped boolean := false;
  v_prog jsonb;
  v_win bigint;
  v_raider int;
  v_pool bigint;
  v_cur_idx bigint := null;
  v_cur_guild text := null;
  v_cur_dmg bigint := 0;
  v_cur_strikes int := 0;
  v_cur_settled boolean := false;
  v_prev_idx bigint := null;
  v_prev_guild text := null;
  v_prev_dmg bigint := 0;
  v_prev_settled boolean := false;
  v_day bigint;
  v_uc_day bigint := null;
  v_uc_mask int := 0;
  v_keys int := 0;
  v_best bigint := 0;
  v_total_strikes int := 0;
  v_life bigint := 0;
  v_wins int := 0;
  v_mvps int := 0;
  v_clears int := 0;
  v_deep int := 0;
  v_floor int := coalesce(p_floor, 0);
  v_floor_hp bigint := 0;
  v_is_first boolean := false;
  v_strike_cur bigint := 0;
  v_strike_items jsonb := '[]'::jsonb;
  v_items_skipped boolean := false;
  v_board_before jsonb;
  v_total_before bigint := 0;
  v_total_after bigint := 0;
  v_success_now boolean := false;
  v_new_cur bigint := 0;
  v_new_prog jsonb;
  v_notice_msg text := null;
  v_snapshot jsonb;
begin
  if v_token = '' then
    return jsonb_build_object('ok', false, 'code', 'INVALID_SESSION', 'error', '세션이 만료되었거나 유효하지 않습니다.');
  end if;

  if v_mode not in ('defense', 'undercroft') then
    return jsonb_build_object('ok', false, 'code', 'INVALID_MODE', 'error', '알 수 없는 출정 유형입니다.');
  end if;

  if v_mode = 'defense' and (v_elapsed < 3000 or v_elapsed > 98000) then
    return jsonb_build_object(
      'ok', false,
      'code', 'INVALID_STRIKE_TIME',
      'error', '유효하지 않은 방어전 기록이거나 제한시간을 초과했습니다.'
    );
  end if;

  if v_mode = 'undercroft' then
    if v_floor < 1 or v_floor > 4 then
      return jsonb_build_object('ok', false, 'code', 'INVALID_FLOOR', 'error', '존재하지 않는 지하 던전 층입니다.');
    end if;
    if v_elapsed < 3000 or v_elapsed > (public.siege_floor_time_sec(v_floor) * 1000 + 8000) then
      return jsonb_build_object(
        'ok', false,
        'code', 'INVALID_CLEAR_TIME',
        'error', '유효하지 않은 지하 던전 기록이거나 제한시간을 초과했습니다.'
      );
    end if;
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

  if v_char.level < 48 then
    return jsonb_build_object(
      'ok', false,
      'code', 'LEVEL_TOO_LOW',
      'required_level', 48,
      'current_level', v_char.level,
      'error', '성소 방어전·지하 던전은 Lv.48 이상 영웅부터 출정할 수 있습니다.'
    );
  end if;

  select g.id, g.name, g.sanctuary_holder_until
    into v_guild
    from public.guild_members gm
    join public.guilds g on g.id = gm.guild_id
   where gm.character_id = v_char.id
   limit 1;
  if found then
    v_guild_id := v_guild.id;
    v_is_holder := (not coalesce(v_char.is_gm, false))
      and v_guild.sanctuary_holder_until is not null
      and v_guild.sanctuary_holder_until > v_now;
  end if;

  if not v_is_holder then
    return jsonb_build_object(
      'ok', false,
      'code', 'NOT_SANCTUARY_HOLDER',
      'error', '결의의 성소를 점령 중인 [성소 수호 결의단] 단원만 출정 결과를 정산할 수 있습니다.'
    );
  end if;

  v_win := floor(extract(epoch from v_now) / 3600)::bigint;
  v_raider := (v_win % 3)::int;
  v_pool := public.siege_pool_hp(v_raider);
  v_day := floor(extract(epoch from v_now) / 86400)::bigint;

  v_prog := public.sanitize_sanctuary_siege(v_char.sanctuary_siege);
  if jsonb_typeof(v_prog -> 'def_window_idx') = 'number' then
    v_cur_idx := (v_prog ->> 'def_window_idx')::bigint;
  end if;
  v_cur_guild := v_prog ->> 'def_guild';
  v_cur_dmg := coalesce((v_prog ->> 'def_damage')::bigint, 0);
  v_cur_strikes := coalesce((v_prog ->> 'def_strikes')::int, 0);
  v_cur_settled := coalesce((v_prog ->> 'def_settled')::boolean, false);
  if jsonb_typeof(v_prog -> 'prev_window_idx') = 'number' then
    v_prev_idx := (v_prog ->> 'prev_window_idx')::bigint;
  end if;
  v_prev_guild := v_prog ->> 'prev_guild';
  v_prev_dmg := coalesce((v_prog ->> 'prev_damage')::bigint, 0);
  v_prev_settled := coalesce((v_prog ->> 'prev_settled')::boolean, false);
  if jsonb_typeof(v_prog -> 'uc_day') = 'number' then
    v_uc_day := (v_prog ->> 'uc_day')::bigint;
  end if;
  v_uc_mask := coalesce((v_prog ->> 'uc_mask')::int, 0);
  v_keys := coalesce((v_prog ->> 'keys')::int, 0);
  v_best := coalesce((v_prog ->> 'best_strike')::bigint, 0);
  v_total_strikes := coalesce((v_prog ->> 'total_strikes')::int, 0);
  v_life := coalesce((v_prog ->> 'lifetime_damage')::bigint, 0);
  v_wins := coalesce((v_prog ->> 'defenses_won')::int, 0);
  v_mvps := coalesce((v_prog ->> 'mvps')::int, 0);
  v_clears := coalesce((v_prog ->> 'clears')::int, 0);
  v_deep := coalesce((v_prog ->> 'deep_clears')::int, 0);

  -- 서버 권위 피해 상한 보정 (전투력 × 0.3 DPS, 최저 1,500 DPS)
  v_dps_x10 := greatest(15000::bigint, (greatest(0, coalesce(v_char.power_score, 0))::bigint * 3));

  if v_mode = 'defense' then
    if v_cur_idx is not null and v_cur_idx = v_win and v_cur_guild is not null and v_cur_guild <> v_guild_id::text then
      return jsonb_build_object(
        'ok', false,
        'code', 'SIEGE_GUILD_MISMATCH',
        'error', '이번 방어전 창은 이전 결의단 소속으로 기록되어 있어 다음 습격 창부터 참여할 수 있습니다.'
      );
    end if;
    if v_cur_idx is not null and v_cur_idx = v_win and v_cur_strikes >= 2 then
      return jsonb_build_object(
        'ok', false,
        'code', 'STRIKES_EXHAUSTED',
        'window_idx', v_win,
        'error', '이번 습격 창의 방어전 출정 횟수(2회)를 모두 사용했습니다. 다음 습격을 기다려 주세요.'
      );
    end if;

    perform 1
      from public.character_items ci
     where ci.character_id = v_char.id
     order by ci.id asc
       for update;

    v_max_dmg := least(150000::bigint, (v_dps_x10 * v_elapsed::bigint) / 10000);
    v_dmg := least(v_raw_dmg, v_max_dmg);
    v_clamped := v_raw_dmg > v_max_dmg;

    -- 창 전환: 직전 창 슬롯 이월 (정산 기한 1개 창을 넘기거나 피해 0이면 수령 불가 처리)
    if v_cur_idx is null or v_cur_idx <> v_win then
      if v_cur_idx is not null then
        if v_cur_idx < v_win - 1 or v_cur_dmg <= 0 then
          v_cur_settled := true;
        end if;
        v_prev_idx := v_cur_idx;
        v_prev_guild := v_cur_guild;
        v_prev_dmg := v_cur_dmg;
        v_prev_settled := v_cur_settled;
      end if;
      v_cur_idx := v_win;
      v_cur_guild := v_guild_id::text;
      v_cur_dmg := 0;
      v_cur_strikes := 0;
      v_cur_settled := false;
    end if;
    if v_cur_guild is null then
      v_cur_guild := v_guild_id::text;
    end if;

    v_is_first := (v_cur_strikes = 0);

    -- 즉시 참여 보상: 피해량 10.0% 뎅 (2,000 ~ 15,000), 창 첫 출정 귀속 결정 1개
    if v_dmg >= 1000 then
      v_strike_cur := greatest(2000::bigint, least(15000::bigint, (v_dmg * 100) / 1000));
      if v_is_first then
        v_strike_items := jsonb_build_array(
          jsonb_build_object('item_id', 'bound_abyss_crystal', 'qty', 1, 'bound', true)
        );
      end if;
    end if;
    if jsonb_array_length(v_strike_items) > 0 then
      if not public.world_boss_grant_items(v_char.id, v_strike_items, false) then
        v_items_skipped := true;
        v_strike_items := '[]'::jsonb;
      end if;
    end if;

    v_board_before := public.sanctuary_siege_board(v_char.room_code, v_guild_id, v_win, 1);
    v_total_before := coalesce((v_board_before ->> 'total_damage')::bigint, 0);
    v_total_after := v_total_before + v_dmg;
    v_success_now := v_dmg > 0 and v_total_before < v_pool and v_total_after >= v_pool;

    v_cur_dmg := least(999999999::bigint, v_cur_dmg + v_dmg);
    v_cur_strikes := least(9, v_cur_strikes + 1);
    v_best := greatest(v_best, v_dmg);
    v_total_strikes := least(9999999, v_total_strikes + 1);
    v_life := least(9000000000000::bigint, v_life + v_dmg);
  else
    -- 지하 비밀 던전: UTC 일 전환 시 일일 격파 마스크 초기화
    if v_uc_day is null or v_uc_day <> v_day then
      v_uc_day := v_day;
      v_uc_mask := 0;
    end if;
    v_floor_hp := public.siege_floor_hp(v_floor);

    if v_floor = 4 then
      if v_uc_mask <> 7 then
        return jsonb_build_object('ok', false, 'code', 'FLOOR_LOCKED', 'error', '지하 1~3층을 오늘 모두 격파해야 심층 통치자의 옥좌가 열립니다.');
      end if;
      if v_keys <= 0 then
        return jsonb_build_object('ok', false, 'code', 'NO_KEY', 'error', '[지하 묘실 열쇠]가 없습니다. 성소 방어전에 성공하면 열쇠를 얻습니다.');
      end if;
    else
      if (v_uc_mask & (1 << (v_floor - 1))) <> 0 then
        return jsonb_build_object('ok', false, 'code', 'FLOOR_ALREADY_CLEARED', 'error', '이 층은 오늘 이미 격파했습니다. (UTC 자정 초기화)');
      end if;
      if v_floor >= 2 and (v_uc_mask & (1 << (v_floor - 2))) = 0 then
        return jsonb_build_object('ok', false, 'code', 'FLOOR_LOCKED', 'error', '이전 층을 먼저 격파해야 합니다.');
      end if;
    end if;

    v_max_dmg := least(v_floor_hp, (v_dps_x10 * (public.siege_floor_time_sec(v_floor)::bigint * 1000)) / 10000);
    v_dmg := least(v_raw_dmg, v_max_dmg);
    v_clamped := v_raw_dmg > v_max_dmg;
    if v_raw_dmg < v_floor_hp or v_max_dmg < v_floor_hp then
      return jsonb_build_object(
        'ok', false,
        'code', 'NOT_CLEARED',
        'floor', v_floor,
        'raw_damage', v_raw_dmg,
        'max_damage', v_max_dmg,
        'floor_hp', v_floor_hp,
        'error', '지하 던전 층 격파 기록이 검증되지 않았습니다.'
      );
    end if;

    perform 1
      from public.character_items ci
     where ci.character_id = v_char.id
     order by ci.id asc
       for update;

    v_strike_cur := public.siege_floor_cronia(v_floor);
    v_strike_items := public.siege_floor_items(v_floor);
    if not public.world_boss_grant_items(v_char.id, v_strike_items, false) then
      v_items_skipped := true;
      v_strike_items := '[]'::jsonb;
    end if;

    if v_floor = 4 then
      v_keys := greatest(0, v_keys - 1);
      v_deep := least(9999999, v_deep + 1);
    else
      v_uc_mask := v_uc_mask | (1 << (v_floor - 1));
    end if;
    v_clears := least(9999999, v_clears + 1);
  end if;

  v_new_prog := public.sanitize_sanctuary_siege(jsonb_build_object(
    'def_window_idx', v_cur_idx,
    'def_guild', v_cur_guild,
    'def_damage', v_cur_dmg,
    'def_strikes', v_cur_strikes,
    'def_settled', v_cur_settled,
    'prev_window_idx', v_prev_idx,
    'prev_guild', v_prev_guild,
    'prev_damage', v_prev_dmg,
    'prev_settled', v_prev_settled,
    'uc_day', v_uc_day,
    'uc_mask', v_uc_mask,
    'keys', v_keys,
    'best_strike', v_best,
    'total_strikes', v_total_strikes,
    'lifetime_damage', v_life,
    'defenses_won', v_wins,
    'mvps', v_mvps,
    'clears', v_clears,
    'deep_clears', v_deep
  ));

  v_new_cur := least(999999999::bigint, v_char.cur + v_strike_cur);

  update public.characters
     set cur = v_new_cur,
         sanctuary_siege = v_new_prog,
         updated_at = v_now
   where id = v_char.id;

  if v_success_now then
    v_notice_msg := left(
      '⚜ 성소 방어전 [' || public.siege_raider_name(v_raider) || '] 방어 성공! 결의단: ' || v_guild.name,
      60
    );
    insert into public.notices (room_code, character_id, name_snapshot, tone, message)
    values (v_char.room_code, v_char.id, v_char.name, 'gold', v_notice_msg);
  end if;

  if v_clamped or v_strike_cur >= 100000 then
    insert into public.audit_log (rpc_name, actor_character_id, payload, ok)
    values (
      'api_sanctuary_siege_strike',
      v_char.id,
      jsonb_build_object(
        'mode', v_mode,
        'window_idx', v_win,
        'floor', v_floor,
        'raw_damage', v_raw_dmg,
        'damage', v_dmg,
        'max_damage', v_max_dmg,
        'clamped', v_clamped,
        'elapsed_ms', v_elapsed,
        'reward_cur', v_strike_cur
      ),
      true
    );
  end if;

  v_snapshot := public.world_boss_inventory_snapshot(v_char.id, false);

  return jsonb_build_object(
    'ok', true,
    'server_time', v_now,
    'mode', v_mode,
    'window_idx', v_win,
    'raider_idx', v_raider,
    'raider_name', public.siege_raider_name(v_raider),
    'floor', v_floor,
    'floor_name', public.siege_floor_name(v_floor),
    'cleared', (v_mode = 'undercroft'),
    'raw_damage', v_raw_dmg,
    'damage', v_dmg,
    'max_damage', v_max_dmg,
    'clamped', v_clamped,
    'elapsed_ms', v_elapsed,
    'first_strike_of_window', v_is_first,
    'my_damage', v_cur_dmg,
    'my_strikes', v_cur_strikes,
    'strikes_left', greatest(0, 2 - v_cur_strikes),
    'best_strike', v_best,
    'pool_hp', v_pool,
    'pool_damage', v_total_after,
    'success', v_total_after >= v_pool and v_mode = 'defense',
    'success_now', v_success_now,
    'keys', v_keys,
    'uc_mask', v_uc_mask,
    'reward_cur', v_strike_cur,
    'reward_items', v_strike_items,
    'items_skipped', v_items_skipped,
    'cur', v_new_cur,
    'sanctuary_siege', v_new_prog,
    'items', v_snapshot -> 'items',
    'warehouse', v_snapshot -> 'warehouse'
  );
end;
$$;

-- ----------------------------------------------------------------------------
-- 8) 신규 서버 권위 RPC: public.api_sanctuary_siege_claim(text)
--    - 종료된 직전 방어전 창(1시간 수령 기한) 성공/위로 정산 수령 + 지하 묘실 열쇠 지급
-- ----------------------------------------------------------------------------
create or replace function public.api_sanctuary_siege_claim(p_session_token text)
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
  v_prog jsonb;
  v_win bigint;
  v_target bigint;
  v_slot text := null;
  v_slot_guild text := null;
  v_slot_dmg bigint := 0;
  v_slot_settled boolean := false;
  v_guild_id uuid := null;
  v_settle jsonb;
  v_items jsonb;
  v_reward_cur bigint := 0;
  v_reward_keys int := 0;
  v_keys int := 0;
  v_wins int := 0;
  v_mvps int := 0;
  v_new_prog jsonb;
  v_new_cur bigint := 0;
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

  if coalesce(v_char.is_gm, false) then
    return jsonb_build_object('ok', false, 'code', 'NOTHING_TO_CLAIM', 'error', '수령할 성소 방어전 정산이 없습니다.');
  end if;

  v_win := floor(extract(epoch from v_now) / 3600)::bigint;
  v_target := v_win - 1;
  v_prog := public.sanitize_sanctuary_siege(v_char.sanctuary_siege);

  if v_target >= 0 then
    if jsonb_typeof(v_prog -> 'def_window_idx') = 'number'
       and (v_prog ->> 'def_window_idx')::bigint = v_target then
      v_slot := 'cur';
      v_slot_guild := v_prog ->> 'def_guild';
      v_slot_dmg := coalesce((v_prog ->> 'def_damage')::bigint, 0);
      v_slot_settled := coalesce((v_prog ->> 'def_settled')::boolean, false);
    elsif jsonb_typeof(v_prog -> 'prev_window_idx') = 'number'
       and (v_prog ->> 'prev_window_idx')::bigint = v_target then
      v_slot := 'prev';
      v_slot_guild := v_prog ->> 'prev_guild';
      v_slot_dmg := coalesce((v_prog ->> 'prev_damage')::bigint, 0);
      v_slot_settled := coalesce((v_prog ->> 'prev_settled')::boolean, false);
    end if;
  end if;

  if v_slot is null or v_slot_settled or v_slot_dmg <= 0 or v_slot_guild is null then
    return jsonb_build_object(
      'ok', false,
      'code', 'NOTHING_TO_CLAIM',
      'error', '수령할 성소 방어전 정산이 없습니다. (종료 후 1시간 이내 · 1회 한정)'
    );
  end if;

  v_guild_id := v_slot_guild::uuid;
  v_settle := public.sanctuary_siege_settlement(v_char.room_code, v_guild_id, v_target, v_char.id, v_slot_dmg);
  v_items := coalesce(v_settle -> 'reward_items', '[]'::jsonb);
  v_reward_cur := coalesce((v_settle ->> 'reward_cur')::bigint, 0);
  v_reward_keys := coalesce((v_settle ->> 'reward_keys')::int, 0);

  perform 1
    from public.character_items ci
   where ci.character_id = v_char.id
   order by ci.id asc
     for update;

  if not public.world_boss_grant_items(v_char.id, v_items, false) then
    return jsonb_build_object(
      'ok', false,
      'code', 'BAG_FULL',
      'error', '가방 공간이 부족합니다. 정리 후 다시 수령해 주세요.'
    );
  end if;

  v_keys := least(3, coalesce((v_prog ->> 'keys')::int, 0) + v_reward_keys);
  v_wins := coalesce((v_prog ->> 'defenses_won')::int, 0);
  v_mvps := coalesce((v_prog ->> 'mvps')::int, 0);
  if coalesce((v_settle ->> 'eligible')::boolean, false) and coalesce((v_settle ->> 'success')::boolean, false) then
    v_wins := least(999999, v_wins + 1);
    if coalesce((v_settle ->> 'rank')::int, 0) = 1 then
      v_mvps := least(999999, v_mvps + 1);
    end if;
  end if;

  v_new_prog := v_prog || jsonb_build_object(
    'keys', v_keys,
    'defenses_won', v_wins,
    'mvps', v_mvps
  );
  if v_slot = 'cur' then
    v_new_prog := v_new_prog || jsonb_build_object('def_settled', true);
  else
    v_new_prog := v_new_prog || jsonb_build_object('prev_settled', true);
  end if;
  v_new_prog := public.sanitize_sanctuary_siege(v_new_prog);

  v_new_cur := least(999999999::bigint, v_char.cur + v_reward_cur);

  update public.characters
     set cur = v_new_cur,
         sanctuary_siege = v_new_prog,
         updated_at = v_now
   where id = v_char.id;

  v_snapshot := public.world_boss_inventory_snapshot(v_char.id, false);

  return jsonb_build_object(
    'ok', true,
    'server_time', v_now,
    'window_idx', v_target,
    'raider_idx', v_settle -> 'raider_idx',
    'raider_name', v_settle -> 'raider_name',
    'damage', v_slot_dmg,
    'pool_hp', v_settle -> 'pool_hp',
    'pool_damage', v_settle -> 'pool_damage',
    'success', v_settle -> 'success',
    'eligible', v_settle -> 'eligible',
    'rank', v_settle -> 'rank',
    'rank_tier', v_settle -> 'rank_tier',
    'reward_cur', v_reward_cur,
    'reward_items', v_items,
    'reward_keys', case when v_keys > coalesce((v_prog ->> 'keys')::int, 0) then v_reward_keys else 0 end,
    'keys', v_keys,
    'cur', v_new_cur,
    'sanctuary_siege', v_new_prog,
    'items', v_snapshot -> 'items',
    'warehouse', v_snapshot -> 'warehouse'
  );
end;
$$;

-- ----------------------------------------------------------------------------
-- 9) RPC: public.api_health() — C37 본문 100% 보존 + C38 성소 방어전·지하 던전 메타 반영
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
    'schema_version', '20270102140000_phase_c38_sanctuary_defense_undercroft',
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
-- 10) 실행 권한 명시적 회수·부여 및 PostgREST 스키마 캐시 리로드
-- ----------------------------------------------------------------------------
revoke all on function public.siege_clamp_num(jsonb, text, text, bigint, bigint) from public, anon, authenticated;
revoke all on function public.sanitize_sanctuary_siege(jsonb) from public, anon, authenticated;
revoke all on function public.siege_slot_damage(jsonb, bigint, text) from public, anon, authenticated;
revoke all on function public.siege_pool_hp(integer) from public, anon, authenticated;
revoke all on function public.siege_raider_name(integer) from public, anon, authenticated;
revoke all on function public.siege_raider_items(integer) from public, anon, authenticated;
revoke all on function public.siege_floor_hp(integer) from public, anon, authenticated;
revoke all on function public.siege_floor_time_sec(integer) from public, anon, authenticated;
revoke all on function public.siege_floor_cronia(integer) from public, anon, authenticated;
revoke all on function public.siege_floor_items(integer) from public, anon, authenticated;
revoke all on function public.siege_floor_name(integer) from public, anon, authenticated;
revoke all on function public.sanctuary_siege_board(text, uuid, bigint, integer) from public, anon, authenticated;
revoke all on function public.sanctuary_siege_rank(text, uuid, bigint, uuid) from public, anon, authenticated;
revoke all on function public.sanctuary_siege_settlement(text, uuid, bigint, uuid, bigint) from public, anon, authenticated;

revoke all on function public.api_sanctuary_siege_status(text) from public;
revoke all on function public.api_sanctuary_siege_strike(text, text, integer, bigint, integer) from public;
revoke all on function public.api_sanctuary_siege_claim(text) from public;
revoke all on function public.api_health() from public;

grant execute on function public.api_sanctuary_siege_status(text) to anon, authenticated;
grant execute on function public.api_sanctuary_siege_strike(text, text, integer, bigint, integer) to anon, authenticated;
grant execute on function public.api_sanctuary_siege_claim(text) to anon, authenticated;
grant execute on function public.api_health() to anon, authenticated;

notify pgrst, 'reload schema';
