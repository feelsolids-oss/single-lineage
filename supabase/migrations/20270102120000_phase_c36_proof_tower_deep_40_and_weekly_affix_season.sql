-- ============================================================================
-- 20270102120000_phase_c36_proof_tower_deep_40_and_weekly_affix_season.sql
-- 발트라 연대기 Phase C36: 3번 엔드컨텐츠 — 증명의 탑 심층(21~40단계) & 주간 변칙 어픽스 시즌제
-- - 재실행 가능한 100% 멱등(Idempotent) SQL (2회 연속 실행 시 오류 0건)
-- - 신규 테이블 추가 0건 (코어 16 / 물리 19 테이블 상한 고정, RPC 66종 고정)
-- - 기존 public.characters.proof_tower JSONB 스키마 하위 호환 확장:
--     * highest_stage 상한 20 -> 40 확장 (21~40단계는 Lv.60 만렙 필수)
--     * 결정론적 7일 UTC 에포크(ptw_<idx>) 기반 6종 주간 변칙 어픽스 시즌 순환
--     * 시즌 진행 필드(season_cycle_id, season_highest_stage 21..40, season_best_ms,
--       season_clears, season_claimed_tiers [25,30,35,40]) 원자 갱신
--     * 심층(21~40단계) 반복 돌파 +25% 시즌 수당 및 매주 25/30/35/40층 시즌 관문 보너스
--     * 주간 도달 정산(api_proof_tower_claim_weekly) 21~40층 보상 확장 (1~20층 100% 보존)
--     * 랭킹 조회(api_proof_tower_rankings) 역대 등반 랭킹 + 이번 주 심층 시즌 랭킹 동시 제공
-- - C30/C31/C35 최신 본문 100% 보존 증분 확장:
--     api_proof_tower_complete, api_proof_tower_claim_weekly, api_proof_tower_rankings,
--     api_gm_action, api_health
-- - 모든 SECURITY DEFINER 함수는 SET search_path = public, extensions 고정
-- - GOWON 공유 프로젝트 내 타 앱 보호 테이블(8종)은 절대 건드리지 않음:
--   gowon_accounts, gowon_rankings, gowon_lounge_chats, gowon_monthly_entries,
--   gowon_monthly_claims, gowon_attendance_claims, user_coupons, eosa_players
-- ============================================================================

comment on column public.characters.proof_tower is
  'Phase C23/C36: 증명의 탑 1~40단계 진행 상태 및 주간 변칙 시즌제 기록(highest_stage 0..40, claimed_stages, best_times, best_highest_ms, last_weekly_cycle, total_clears, season_cycle_id, season_highest_stage, season_best_ms, season_clears, season_claimed_tiers)';

-- ----------------------------------------------------------------------------
-- 1) 내부 결정론적 주간 변칙 어픽스 시즌 식별 함수
-- ----------------------------------------------------------------------------
create or replace function public.resolve_proof_tower_season_affix_id(p_week_idx bigint)
returns text
language sql
immutable
set search_path = public
as $$
  select case (((coalesce(p_week_idx, 0) % 6) + 6) % 6)
    when 0 then 'season_blood_eclipse'
    when 1 then 'season_iron_bulwark'
    when 2 then 'season_cataclysm_brand'
    when 3 then 'season_void_drought'
    when 4 then 'season_ashen_frenzy'
    else 'season_executioner_hourglass'
  end;
$$;

-- ----------------------------------------------------------------------------
-- 2) RPC: public.api_proof_tower_complete(text, integer, integer)
--    - 1~40단계 순차 돌파 검증 (21~40단계 심층은 Lv.60 필수)
--    - 최초 돌파 확정 보상(1~40단계) / 심층 반복 +25% 시즌 수당 / 매주 25·30·35·40층 시즌 관문 보너스
--    - GM 9중 격리(지급 아이템 bound=true 일치 및 자동 전광판 공지 제외) 완벽 준수
-- ----------------------------------------------------------------------------
create or replace function public.api_proof_tower_complete(
  p_session_token text,
  p_stage integer,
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
  v_week_idx bigint := floor(extract(epoch from v_now) / 604800)::bigint;
  v_cycle_id text := 'ptw_' || v_week_idx::text;
  v_season_idx int := (((v_week_idx % 6) + 6) % 6)::int;
  v_season_affix_id text := public.resolve_proof_tower_season_affix_id(v_week_idx);
  v_char_id uuid;
  v_char public.characters%rowtype;
  v_is_gm boolean := false;
  v_stage int := coalesce(p_stage, 0);
  v_is_deep boolean := false;
  v_elapsed int := coalesce(p_elapsed_ms, 0);
  v_base_time_limit_ms int := 75000;
  v_eff_time_limit_ms int := 75000;
  v_pt jsonb := '{}'::jsonb;
  v_highest int := 0;
  v_new_highest int := 0;
  v_claimed jsonb := '[]'::jsonb;
  v_new_claimed jsonb := '[]'::jsonb;
  v_best_times jsonb := '{}'::jsonb;
  v_prev_best int := null;
  v_new_best int := null;
  v_is_new_record boolean := false;
  v_best_highest_ms int := null;
  v_total_clears int := 0;
  v_is_first_clear boolean := false;

  v_prev_season_cycle text := null;
  v_season_highest int := 0;
  v_season_best_ms int := null;
  v_season_clears int := 0;
  v_season_claimed jsonb := '[]'::jsonb;
  v_is_new_season_record boolean := false;
  v_season_gate_claimed boolean := false;
  v_season_bonus_cur bigint := 0;
  v_gate_cur bigint := 0;
  v_gate_items jsonb := '[]'::jsonb;

  v_base_repeat_cur bigint := 0;
  v_reward_cur bigint := 0;
  v_raw_items jsonb := '[]'::jsonb;
  v_reward_items jsonb := '[]'::jsonb;
  v_rew record;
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

  if v_stage < 1 or v_stage > 40 then
    return jsonb_build_object('ok', false, 'code', 'INVALID_STAGE', 'error', '유효하지 않은 증명의 탑 단계(1~40단계)입니다.');
  end if;

  v_is_deep := (v_stage >= 21);

  v_base_time_limit_ms := case
    when v_stage <= 5 then 75000
    when v_stage <= 10 then 80000
    when v_stage <= 15 then 85000
    when v_stage <= 18 then 90000
    when v_stage = 19 then 95000
    when v_stage = 20 then 105000
    when v_stage <= 24 then 120000
    when v_stage = 25 then 125000
    when v_stage <= 29 then 130000
    when v_stage = 30 then 135000
    when v_stage <= 34 then 140000
    when v_stage = 35 then 145000
    when v_stage <= 38 then 150000
    when v_stage = 39 then 155000
    else 160000
  end;

  -- 집행관의 모래시계(index 5) 시즌 중 심층(21~40단계)은 제한시간 -10% 단축 (자정 주차 경계 그레이스 3초 허용)
  if v_is_deep and v_season_idx = 5 then
    v_eff_time_limit_ms := round((v_base_time_limit_ms::numeric * 0.9) / 1000.0)::int * 1000;
  else
    v_eff_time_limit_ms := v_base_time_limit_ms;
  end if;

  if v_elapsed < 2500 or v_elapsed > v_base_time_limit_ms + 3000 then
    return jsonb_build_object(
      'ok', false,
      'code', 'INVALID_ELAPSED_TIME',
      'error', '유효하지 않은 클리어 기록이거나 제한시간을 초과했습니다.'
    );
  end if;
  v_elapsed := least(v_elapsed, v_eff_time_limit_ms);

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

  if v_char.level < 20 then
    return jsonb_build_object(
      'ok', false,
      'code', 'LEVEL_TOO_LOW',
      'error', '증명의 탑은 Lv.20 이상 영웅부터 정산할 수 있습니다.'
    );
  end if;

  if v_is_deep and v_char.level < 60 then
    return jsonb_build_object(
      'ok', false,
      'code', 'DEEP_FLOOR_LEVEL_REQUIRED',
      'error', '증명의 탑 심층(21~40단계)은 Lv.60 만렙 영웅부터 도전 및 정산할 수 있습니다.'
    );
  end if;

  perform 1
    from public.character_items ci
   where ci.character_id = v_char.id
   order by ci.id asc
     for update;

  v_pt := case
    when v_char.proof_tower is not null and jsonb_typeof(v_char.proof_tower) = 'object'
      then v_char.proof_tower
    else '{}'::jsonb
  end;

  v_highest := greatest(0, least(40, coalesce((v_pt->>'highest_stage')::int, 0)));
  if v_stage > v_highest + 1 then
    return jsonb_build_object(
      'ok', false,
      'code', 'STAGE_LOCKED',
      'error', '이전 단계를 먼저 돌파해야 해당 단계 보상을 정산할 수 있습니다.'
    );
  end if;

  v_claimed := case
    when v_pt ? 'claimed_stages' and jsonb_typeof(v_pt->'claimed_stages') = 'array'
      then v_pt->'claimed_stages'
    else '[]'::jsonb
  end;
  v_best_times := case
    when v_pt ? 'best_times' and jsonb_typeof(v_pt->'best_times') = 'object'
      then v_pt->'best_times'
    else '{}'::jsonb
  end;
  v_total_clears := greatest(0, coalesce((v_pt->>'total_clears')::int, 0));

  -- 현재 주차 시즌 진행 상태 복원 (주차가 바뀌면 자동 초기화)
  v_prev_season_cycle := nullif(trim(coalesce(v_pt->>'season_cycle_id', '')), '');
  if v_prev_season_cycle = v_cycle_id then
    v_season_highest := greatest(0, least(40, coalesce((v_pt->>'season_highest_stage')::int, 0)));
    if v_season_highest < 21 then
      v_season_highest := 0;
    end if;
    if v_season_highest >= 21 and v_pt ? 'season_best_ms' and jsonb_typeof(v_pt->'season_best_ms') = 'number' then
      v_season_best_ms := (v_pt->>'season_best_ms')::int;
    end if;
    v_season_clears := greatest(0, least(99999, coalesce((v_pt->>'season_clears')::int, 0)));
    if v_pt ? 'season_claimed_tiers' and jsonb_typeof(v_pt->'season_claimed_tiers') = 'array' then
      v_season_claimed := v_pt->'season_claimed_tiers';
    end if;
  end if;

  v_is_first_clear := not (v_claimed @> to_jsonb(v_stage));

  if v_is_first_clear then
    case v_stage
      when 1 then
        v_reward_cur := 15000;
        v_raw_items := '[{"item_id":"bound_abyss_crystal","qty":2}]'::jsonb;
      when 2 then
        v_reward_cur := 20000;
        v_raw_items := '[{"item_id":"star_iron","qty":2},{"item_id":"bound_abyss_crystal","qty":2}]'::jsonb;
      when 3 then
        v_reward_cur := 26000;
        v_raw_items := '[{"item_id":"soul_bond_stone","qty":3},{"item_id":"bound_abyss_crystal","qty":3}]'::jsonb;
      when 4 then
        v_reward_cur := 34000;
        v_raw_items := '[{"item_id":"blessed_scroll","qty":1},{"item_id":"star_iron","qty":3}]'::jsonb;
      when 5 then
        v_reward_cur := 45000;
        v_raw_items := '[{"item_id":"blessed_scroll","qty":2},{"item_id":"bound_abyss_crystal","qty":4},{"item_id":"star_iron","qty":3}]'::jsonb;
      when 6 then
        v_reward_cur := 55000;
        v_raw_items := '[{"item_id":"hellfire_ember","qty":4},{"item_id":"bound_abyss_crystal","qty":5}]'::jsonb;
      when 7 then
        v_reward_cur := 66000;
        v_raw_items := '[{"item_id":"abyssal_bone_shard","qty":3},{"item_id":"bound_abyss_crystal","qty":5}]'::jsonb;
      when 8 then
        v_reward_cur := 78000;
        v_raw_items := '[{"item_id":"blessed_scroll","qty":2},{"item_id":"soul_bond_stone","qty":4}]'::jsonb;
      when 9 then
        v_reward_cur := 90000;
        v_raw_items := '[{"item_id":"abyssal_bone_shard","qty":4},{"item_id":"bound_abyss_crystal","qty":6}]'::jsonb;
      when 10 then
        v_reward_cur := 110000;
        v_raw_items := '[{"item_id":"arcane_leap_scroll","qty":1},{"item_id":"bound_abyss_crystal","qty":8},{"item_id":"blessed_scroll","qty":2}]'::jsonb;
      when 11 then
        v_reward_cur := 125000;
        v_raw_items := '[{"item_id":"black_wyrm_scale","qty":3},{"item_id":"bound_abyss_crystal","qty":8}]'::jsonb;
      when 12 then
        v_reward_cur := 140000;
        v_raw_items := '[{"item_id":"black_wyrm_scale","qty":4},{"item_id":"blessed_scroll","qty":3}]'::jsonb;
      when 13 then
        v_reward_cur := 155000;
        v_raw_items := '[{"item_id":"bound_abyss_crystal","qty":10},{"item_id":"star_iron","qty":6}]'::jsonb;
      when 14 then
        v_reward_cur := 170000;
        v_raw_items := '[{"item_id":"black_wyrm_scale","qty":5},{"item_id":"arcane_leap_scroll","qty":1}]'::jsonb;
      when 15 then
        v_reward_cur := 200000;
        v_raw_items := '[{"item_id":"arcane_leap_scroll","qty":2},{"item_id":"archwyrm_flame_heart","qty":1},{"item_id":"bound_abyss_crystal","qty":12}]'::jsonb;
      when 16 then
        v_reward_cur := 230000;
        v_raw_items := '[{"item_id":"bound_abyss_crystal","qty":14},{"item_id":"blessed_scroll","qty":3}]'::jsonb;
      when 17 then
        v_reward_cur := 265000;
        v_raw_items := '[{"item_id":"arcane_leap_scroll","qty":2},{"item_id":"black_wyrm_scale","qty":6}]'::jsonb;
      when 18 then
        v_reward_cur := 310000;
        v_raw_items := '[{"item_id":"archwyrm_flame_heart","qty":2},{"item_id":"bound_abyss_crystal","qty":16},{"item_id":"arcane_leap_scroll","qty":2}]'::jsonb;
      when 19 then
        v_reward_cur := 380000;
        v_raw_items := '[{"item_id":"archwyrm_flame_heart","qty":2},{"item_id":"arcane_leap_scroll","qty":3},{"item_id":"bound_abyss_crystal","qty":20}]'::jsonb;
      when 20 then
        v_reward_cur := 500000;
        v_raw_items := '[{"item_id":"archwyrm_flame_heart","qty":3},{"item_id":"arcane_leap_scroll","qty":4},{"item_id":"bound_abyss_crystal","qty":25}]'::jsonb;
      when 21 then
        v_reward_cur := 310000;
        v_raw_items := '[{"item_id":"bound_abyss_crystal","qty":18},{"item_id":"black_wyrm_scale","qty":4}]'::jsonb;
      when 22 then
        v_reward_cur := 340000;
        v_raw_items := '[{"item_id":"blessed_scroll","qty":4},{"item_id":"abyssal_bone_shard","qty":6}]'::jsonb;
      when 23 then
        v_reward_cur := 370000;
        v_raw_items := '[{"item_id":"arcane_leap_scroll","qty":2},{"item_id":"ancient_dragon_relic","qty":6}]'::jsonb;
      when 24 then
        v_reward_cur := 400000;
        v_raw_items := '[{"item_id":"bound_abyss_crystal","qty":22},{"item_id":"black_wyrm_scale","qty":6}]'::jsonb;
      when 25 then
        v_reward_cur := 460000;
        v_raw_items := '[{"item_id":"archwyrm_flame_heart","qty":2},{"item_id":"arcane_leap_scroll","qty":3},{"item_id":"bound_abyss_crystal","qty":26}]'::jsonb;
      when 26 then
        v_reward_cur := 490000;
        v_raw_items := '[{"item_id":"blessed_scroll","qty":5},{"item_id":"hellfire_ember","qty":10}]'::jsonb;
      when 27 then
        v_reward_cur := 525000;
        v_raw_items := '[{"item_id":"bound_abyss_crystal","qty":26},{"item_id":"abyssal_bone_shard","qty":8}]'::jsonb;
      when 28 then
        v_reward_cur := 560000;
        v_raw_items := '[{"item_id":"arcane_leap_scroll","qty":3},{"item_id":"black_wyrm_scale","qty":7}]'::jsonb;
      when 29 then
        v_reward_cur := 600000;
        v_raw_items := '[{"item_id":"ancient_dragon_relic","qty":8},{"item_id":"bound_abyss_crystal","qty":28}]'::jsonb;
      when 30 then
        v_reward_cur := 680000;
        v_raw_items := '[{"item_id":"archwyrm_flame_heart","qty":3},{"item_id":"arcane_leap_scroll","qty":4},{"item_id":"bound_abyss_crystal","qty":32}]'::jsonb;
      when 31 then
        v_reward_cur := 720000;
        v_raw_items := '[{"item_id":"blessed_scroll","qty":6},{"item_id":"black_wyrm_scale","qty":8}]'::jsonb;
      when 32 then
        v_reward_cur := 760000;
        v_raw_items := '[{"item_id":"bound_abyss_crystal","qty":32},{"item_id":"star_iron","qty":12}]'::jsonb;
      when 33 then
        v_reward_cur := 805000;
        v_raw_items := '[{"item_id":"arcane_leap_scroll","qty":4},{"item_id":"abyssal_bone_shard","qty":10}]'::jsonb;
      when 34 then
        v_reward_cur := 850000;
        v_raw_items := '[{"item_id":"archwyrm_flame_heart","qty":3},{"item_id":"ancient_dragon_relic","qty":10}]'::jsonb;
      when 35 then
        v_reward_cur := 950000;
        v_raw_items := '[{"item_id":"archwyrm_flame_heart","qty":4},{"item_id":"arcane_leap_scroll","qty":5},{"item_id":"bound_abyss_crystal","qty":40}]'::jsonb;
      when 36 then
        v_reward_cur := 1000000;
        v_raw_items := '[{"item_id":"blessed_scroll","qty":7},{"item_id":"black_wyrm_scale","qty":10}]'::jsonb;
      when 37 then
        v_reward_cur := 1050000;
        v_raw_items := '[{"item_id":"arcane_leap_scroll","qty":5},{"item_id":"bound_abyss_crystal","qty":42}]'::jsonb;
      when 38 then
        v_reward_cur := 1110000;
        v_raw_items := '[{"item_id":"archwyrm_flame_heart","qty":4},{"item_id":"abyssal_bone_shard","qty":12}]'::jsonb;
      when 39 then
        v_reward_cur := 1180000;
        v_raw_items := '[{"item_id":"archwyrm_flame_heart","qty":5},{"item_id":"arcane_leap_scroll","qty":6},{"item_id":"bound_abyss_crystal","qty":46}]'::jsonb;
      when 40 then
        v_reward_cur := 1350000;
        v_raw_items := '[{"item_id":"archwyrm_flame_heart","qty":6},{"item_id":"arcane_leap_scroll","qty":8},{"item_id":"bound_abyss_crystal","qty":60}]'::jsonb;
    end case;

    select coalesce(jsonb_agg(x order by x), '[]'::jsonb)
      into v_new_claimed
      from (
        select distinct val::int as x
          from jsonb_array_elements_text(v_claimed || to_jsonb(v_stage)) as val
         where val ~ '^\d+$'
      ) sub;
  else
    v_new_claimed := v_claimed;
    v_raw_items := '[]'::jsonb;
    v_base_repeat_cur := case v_stage
      when 1 then 1200
      when 2 then 1500
      when 3 then 1800
      when 4 then 2200
      when 5 then 2800
      when 6 then 3400
      when 7 then 4000
      when 8 then 4700
      when 9 then 5500
      when 10 then 6500
      when 11 then 7500
      when 12 then 8500
      when 13 then 9500
      when 14 then 10500
      when 15 then 12000
      when 16 then 13500
      when 17 then 15000
      when 18 then 16500
      when 19 then 18000
      when 20 then 20000
      when 21 then 21500
      when 22 then 23000
      when 23 then 24500
      when 24 then 26000
      when 25 then 28000
      when 26 then 29500
      when 27 then 31000
      when 28 then 32500
      when 29 then 34000
      when 30 then 36000
      when 31 then 37500
      when 32 then 39000
      when 33 then 40500
      when 34 then 42000
      when 35 then 44000
      when 36 then 45500
      when 37 then 47000
      when 38 then 48500
      when 39 then 50000
      when 40 then 55000
      else 55000
    end;

    if v_is_deep then
      v_reward_cur := floor(v_base_repeat_cur::numeric * 1.25)::bigint;
      v_season_bonus_cur := greatest(0::bigint, v_reward_cur - v_base_repeat_cur);
    else
      v_reward_cur := v_base_repeat_cur;
    end if;
  end if;

  -- [Phase C36] 주간 심층 시즌 관문(25 / 30 / 35 / 40단계) 주차당 1회 정복 보너스 합산
  if v_is_deep and v_stage in (25, 30, 35, 40) and not (v_season_claimed @> to_jsonb(v_stage)) then
    v_season_gate_claimed := true;
    case v_stage
      when 25 then
        v_gate_cur := 80000;
        v_gate_items := '[{"item_id":"bound_abyss_crystal","qty":6}]'::jsonb;
      when 30 then
        v_gate_cur := 120000;
        v_gate_items := '[{"item_id":"bound_abyss_crystal","qty":8},{"item_id":"arcane_leap_scroll","qty":1}]'::jsonb;
      when 35 then
        v_gate_cur := 170000;
        v_gate_items := '[{"item_id":"bound_abyss_crystal","qty":10},{"item_id":"arcane_leap_scroll","qty":1},{"item_id":"black_wyrm_scale","qty":3}]'::jsonb;
      when 40 then
        v_gate_cur := 250000;
        v_gate_items := '[{"item_id":"bound_abyss_crystal","qty":15},{"item_id":"arcane_leap_scroll","qty":2},{"item_id":"archwyrm_flame_heart","qty":1}]'::jsonb;
    end case;

    v_reward_cur := v_reward_cur + v_gate_cur;
    v_season_bonus_cur := v_season_bonus_cur + v_gate_cur;
    v_raw_items := v_raw_items || v_gate_items;

    select coalesce(jsonb_agg(x order by x), '[]'::jsonb)
      into v_season_claimed
      from (
        select distinct val::int as x
          from jsonb_array_elements_text(v_season_claimed || to_jsonb(v_stage)) as val
         where val in ('25', '30', '35', '40')
      ) sub;
  end if;

  -- 동일 item_id 보상 병합
  if jsonb_array_length(v_raw_items) > 0 then
    select coalesce(
             jsonb_agg(
               jsonb_build_object('item_id', agg.item_id, 'qty', agg.total_qty)
               order by agg.first_ord asc
             ),
             '[]'::jsonb
           )
      into v_reward_items
      from (
        select
          (e.elem->>'item_id')::text as item_id,
          sum(greatest(1, coalesce((e.elem->>'qty')::int, 1)))::int as total_qty,
          min(e.ord)::int as first_ord
        from jsonb_array_elements(v_raw_items) with ordinality as e(elem, ord)
        group by (e.elem->>'item_id')::text
      ) agg;
  else
    v_reward_items := '[]'::jsonb;
  end if;

  -- 클리어 보급 아이템 가방 적재 (기존 스택 우선 합산, 없으면 0~49 빈 슬롯 배정)
  for v_rew in
    select
      (e->>'item_id')::text as item_id,
      greatest(1, coalesce((e->>'qty')::int, 1)) as qty
    from jsonb_array_elements(v_reward_items) as e
  loop
    v_is_bound := (v_rew.item_id = 'bound_abyss_crystal' or v_is_gm);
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
         set qty = least(9999, v_existing_qty + v_rew.qty)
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
          'error', '소모품·재료 가방(50칸)에 빈 공간이 없어 증명의 탑 보상을 수령할 수 없습니다.'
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

  if v_best_times ? (v_stage::text) and jsonb_typeof(v_best_times->(v_stage::text)) = 'number' then
    v_prev_best := (v_best_times->>(v_stage::text))::int;
  end if;

  if v_prev_best is null or v_elapsed < v_prev_best then
    v_new_best := v_elapsed;
    v_is_new_record := true;
    v_best_times := jsonb_set(v_best_times, array[v_stage::text], to_jsonb(v_elapsed), true);
  else
    v_new_best := v_prev_best;
    v_is_new_record := false;
  end if;

  v_new_highest := greatest(v_highest, v_stage);
  if v_best_times ? (v_new_highest::text) and jsonb_typeof(v_best_times->(v_new_highest::text)) = 'number' then
    v_best_highest_ms := (v_best_times->>(v_new_highest::text))::int;
  else
    v_best_highest_ms := v_elapsed;
  end if;

  if v_is_deep then
    v_season_clears := least(99999, v_season_clears + 1);
    if v_stage > v_season_highest then
      v_season_highest := v_stage;
      v_season_best_ms := v_elapsed;
      v_is_new_season_record := true;
    elsif v_stage = v_season_highest and (v_season_best_ms is null or v_elapsed < v_season_best_ms) then
      v_season_best_ms := v_elapsed;
      v_is_new_season_record := true;
    end if;
  end if;

  v_total_clears := v_total_clears + 1;
  v_pt := jsonb_build_object(
    'highest_stage', v_new_highest,
    'claimed_stages', v_new_claimed,
    'best_times', v_best_times,
    'best_highest_ms', v_best_highest_ms,
    'last_weekly_cycle', v_pt->'last_weekly_cycle',
    'total_clears', v_total_clears,
    'season_cycle_id', v_cycle_id,
    'season_affix_id', v_season_affix_id,
    'season_highest_stage', v_season_highest,
    'season_best_ms', v_season_best_ms,
    'season_clears', v_season_clears,
    'season_claimed_tiers', v_season_claimed,
    'updated_at', v_now
  );

  v_new_cur := least(999999999::bigint, v_char.cur + v_reward_cur);

  update public.characters
     set cur = v_new_cur,
         proof_tower = v_pt,
         updated_at = v_now
   where id = v_char.id;

  if not v_is_gm and v_is_first_clear and v_stage in (10, 15, 17, 18, 19, 20, 25, 30, 35, 40) then
    v_notice_msg := left(
      '🗼 [' || v_char.name || ']님이 증명의 탑 ' ||
      (case when v_is_deep then '심층 ' else '' end) ||
      v_stage::text || '단계를 최초 돌파했습니다!',
      60
    );
    insert into public.notices (room_code, character_id, name_snapshot, tone, message)
    values (v_char.room_code, v_char.id, v_char.name, 'gold', v_notice_msg);
  end if;

  insert into public.audit_log (rpc_name, actor_character_id, payload, ok)
  values (
    'api_proof_tower_complete',
    v_char.id,
    jsonb_build_object(
      'stage', v_stage,
      'elapsed_ms', v_elapsed,
      'first_clear', v_is_first_clear,
      'season_cycle_id', v_cycle_id,
      'season_affix_id', v_season_affix_id,
      'season_gate_claimed', v_season_gate_claimed,
      'season_bonus_cur', v_season_bonus_cur,
      'is_new_record', v_is_new_record,
      'reward_cur', v_reward_cur,
      'reward_items', v_reward_items,
      'highest_stage', v_new_highest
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
    'stage', v_stage,
    'elapsed_ms', v_elapsed,
    'best_ms', v_new_best,
    'first_clear', v_is_first_clear,
    'season_cycle_id', v_cycle_id,
    'season_affix_id', v_season_affix_id,
    'season_gate_claimed', v_season_gate_claimed,
    'season_bonus_cur', v_season_bonus_cur,
    'is_new_record', v_is_new_record,
    'is_new_season_record', v_is_new_season_record,
    'reward_cur', v_reward_cur,
    'reward_items', v_reward_items,
    'cur', v_new_cur,
    'proof_tower', v_pt,
    'items', v_items,
    'warehouse', v_warehouse,
    'synced_at', v_now
  );
end;
$$;

-- ----------------------------------------------------------------------------
-- 3) RPC: public.api_proof_tower_claim_weekly(text)
--    - 1~40단계 최고 도달 기준 주간 정산 보상 (1~20단계 공식 100% 보존 + 21~40단계 심층 보상 확장)
-- ----------------------------------------------------------------------------
create or replace function public.api_proof_tower_claim_weekly(
  p_session_token text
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
  v_week_idx bigint;
  v_cycle_id text;
  v_char_id uuid;
  v_char public.characters%rowtype;
  v_is_gm boolean := false;
  v_pt jsonb := '{}'::jsonb;
  v_highest int := 0;
  v_last_cycle text := null;
  v_reward_cur bigint := 0;
  v_reward_items jsonb := '[]'::jsonb;
  v_crystal_qty int := 0;
  v_stone_qty int := 0;
  v_bless_qty int := 0;
  v_leap_qty int := 0;
  v_scale_qty int := 0;
  v_heart_qty int := 0;
  v_rew record;
  v_is_bound boolean := false;
  v_existing_id bigint := null;
  v_existing_qty int := 0;
  v_next_slot smallint := null;
  v_new_cur bigint := 0;
  v_items jsonb := '[]'::jsonb;
  v_warehouse jsonb := '[]'::jsonb;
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

  perform 1
    from public.character_items ci
   where ci.character_id = v_char.id
   order by ci.id asc
     for update;

  v_pt := case
    when v_char.proof_tower is not null and jsonb_typeof(v_char.proof_tower) = 'object'
      then v_char.proof_tower
    else '{}'::jsonb
  end;

  v_highest := greatest(0, least(40, coalesce((v_pt->>'highest_stage')::int, 0)));
  if v_highest < 1 then
    return jsonb_build_object(
      'ok', false,
      'code', 'NO_CLEARED_STAGE',
      'error', '증명의 탑 1단계 이상 돌파한 뒤 주간 도달 보상을 정산할 수 있습니다.'
    );
  end if;

  v_week_idx := floor(extract(epoch from v_now) / 604800)::bigint;
  v_cycle_id := 'ptw_' || v_week_idx::text;
  v_last_cycle := nullif(trim(coalesce(v_pt->>'last_weekly_cycle', '')), '');

  if v_last_cycle = v_cycle_id then
    return jsonb_build_object(
      'ok', false,
      'code', 'ALREADY_CLAIMED_THIS_WEEK',
      'cycle_id', v_cycle_id,
      'error', '이번 주간 회차의 증명의 탑 도달 보상을 이미 수령했습니다.'
    );
  end if;

  v_reward_cur := (v_highest::bigint * 12000)
    + (case when v_highest >= 10 then 30000 else 0 end)
    + (case when v_highest >= 15 then 60000 else 0 end)
    + (case when v_highest >= 20 then 120000 else 0 end)
    + (case when v_highest >= 25 then 150000 else 0 end)
    + (case when v_highest >= 30 then 200000 else 0 end)
    + (case when v_highest >= 35 then 250000 else 0 end)
    + (case when v_highest >= 40 then 350000 else 0 end);

  v_crystal_qty := greatest(
    2,
    floor(v_highest::numeric * 0.8)::int
      + (case when v_highest >= 15 then 4 else 0 end)
      + (case when v_highest >= 25 then 6 else 0 end)
      + (case when v_highest >= 35 then 8 else 0 end)
  );
  v_stone_qty := greatest(2, ceil(v_highest::numeric / 3.0)::int);

  v_reward_items := jsonb_build_array(
    jsonb_build_object('item_id', 'bound_abyss_crystal', 'qty', v_crystal_qty),
    jsonb_build_object('item_id', 'soul_bond_stone', 'qty', v_stone_qty)
  );

  if v_highest >= 5 then
    v_bless_qty := case
      when v_highest >= 35 then 6
      when v_highest >= 25 then 4
      when v_highest >= 15 then 3
      when v_highest >= 10 then 2
      else 1
    end;
    v_reward_items := v_reward_items || jsonb_build_array(
      jsonb_build_object('item_id', 'blessed_scroll', 'qty', v_bless_qty)
    );
  end if;

  if v_highest >= 12 then
    v_leap_qty := case
      when v_highest >= 40 then 5
      when v_highest >= 30 then 4
      when v_highest >= 25 then 3
      when v_highest >= 20 then 2
      else 1
    end;
    v_reward_items := v_reward_items || jsonb_build_array(
      jsonb_build_object('item_id', 'arcane_leap_scroll', 'qty', v_leap_qty)
    );
  end if;

  if v_highest >= 21 then
    v_scale_qty := case
      when v_highest >= 35 then 6
      when v_highest >= 28 then 4
      else 2
    end;
    v_reward_items := v_reward_items || jsonb_build_array(
      jsonb_build_object('item_id', 'black_wyrm_scale', 'qty', v_scale_qty)
    );
  end if;

  if v_highest >= 30 then
    v_heart_qty := case
      when v_highest >= 40 then 3
      when v_highest >= 35 then 2
      else 1
    end;
    v_reward_items := v_reward_items || jsonb_build_array(
      jsonb_build_object('item_id', 'archwyrm_flame_heart', 'qty', v_heart_qty)
    );
  end if;

  for v_rew in
    select
      (e->>'item_id')::text as item_id,
      greatest(1, coalesce((e->>'qty')::int, 1)) as qty
    from jsonb_array_elements(v_reward_items) as e
  loop
    v_is_bound := (v_rew.item_id = 'bound_abyss_crystal' or v_is_gm);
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
         set qty = least(9999, v_existing_qty + v_rew.qty)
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
          'error', '소모품·재료 가방(50칸)에 빈 공간이 없어 주간 정산 보상을 수령할 수 없습니다.'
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

  v_pt := jsonb_set(v_pt, '{last_weekly_cycle}', to_jsonb(v_cycle_id), true);
  v_pt := jsonb_set(v_pt, '{updated_at}', to_jsonb(v_now), true);
  v_new_cur := least(999999999::bigint, v_char.cur + v_reward_cur);

  update public.characters
     set cur = v_new_cur,
         proof_tower = v_pt,
         updated_at = v_now
   where id = v_char.id;

  insert into public.audit_log (rpc_name, actor_character_id, payload, ok)
  values (
    'api_proof_tower_claim_weekly',
    v_char.id,
    jsonb_build_object(
      'cycle_id', v_cycle_id,
      'highest_stage', v_highest,
      'reward_cur', v_reward_cur,
      'reward_items', v_reward_items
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
    'cycle_id', v_cycle_id,
    'highest_stage', v_highest,
    'reward_cur', v_reward_cur,
    'reward_items', v_reward_items,
    'cur', v_new_cur,
    'proof_tower', v_pt,
    'items', v_items,
    'warehouse', v_warehouse,
    'synced_at', v_now
  );
end;
$$;

-- ----------------------------------------------------------------------------
-- 4) RPC: public.api_proof_tower_rankings(text, integer)
--    - 무잠금(Read-Only) 역대 최고 등반(1~40층) 랭킹 + 이번 주 심층 시즌(21~40층) 랭킹 조회 (GM 제외)
-- ----------------------------------------------------------------------------
create or replace function public.api_proof_tower_rankings(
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
  v_cycle_id text;
  v_season_affix_id text;
  v_rem_sec int;
  v_rankings jsonb := '[]'::jsonb;
  v_season_rankings jsonb := '[]'::jsonb;
begin
  if v_token = '' then
    return jsonb_build_object('ok', false, 'code', 'INVALID_SESSION', 'error', '세션이 만료되었거나 유효하지 않습니다.');
  end if;

  v_token_hash := encode(extensions.digest(convert_to(v_token, 'UTF8'), 'sha256'), 'hex');

  select
    c.id,
    c.room_code,
    c.name,
    coalesce(c.proof_tower, '{}'::jsonb) as proof_tower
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
  v_cycle_id := 'ptw_' || v_week_idx::text;
  v_season_affix_id := public.resolve_proof_tower_season_affix_id(v_week_idx);
  v_rem_sec := greatest(0, ceil(((v_week_idx + 1) * 604800) - extract(epoch from v_now))::int);

  -- 1) 역대 최고 등반(1~40단계) 랭킹
  select coalesce(
           jsonb_agg(
             jsonb_build_object(
               'character_id', r.id,
               'nickname', r.name,
               'class_id', r.class_id,
               'level', r.level,
               'power_score', r.power_score,
               'highest_stage', r.highest_stage,
               'best_highest_ms', r.best_highest_ms,
               'total_clears', r.total_clears
             )
           ),
           '[]'::jsonb
         )
    into v_rankings
    from (
      select
        c.id,
        c.name,
        c.class_id,
        c.level,
        c.power_score,
        greatest(0, least(40, coalesce((c.proof_tower->>'highest_stage')::int, 0))) as highest_stage,
        case
          when c.proof_tower ? 'best_highest_ms' and jsonb_typeof(c.proof_tower->'best_highest_ms') = 'number'
            then (c.proof_tower->>'best_highest_ms')::int
          else null
        end as best_highest_ms,
        greatest(0, coalesce((c.proof_tower->>'total_clears')::int, 0)) as total_clears,
        c.updated_at
      from public.characters c
      where c.room_code = v_caller.room_code
        and c.deleted_at is null
        and coalesce(c.is_gm, false) = false
        and greatest(0, least(40, coalesce((c.proof_tower->>'highest_stage')::int, 0))) > 0
      order by
        greatest(0, least(40, coalesce((c.proof_tower->>'highest_stage')::int, 0))) desc,
        case
          when c.proof_tower ? 'best_highest_ms' and jsonb_typeof(c.proof_tower->'best_highest_ms') = 'number'
            then (c.proof_tower->>'best_highest_ms')::int
          else null
        end asc nulls last,
        c.power_score desc,
        c.level desc,
        c.updated_at asc
      limit v_limit
    ) r;

  -- 2) 이번 주 주간 변칙 시즌 심층(21~40단계) 랭킹
  select coalesce(
           jsonb_agg(
             jsonb_build_object(
               'character_id', sr.id,
               'nickname', sr.name,
               'class_id', sr.class_id,
               'level', sr.level,
               'power_score', sr.power_score,
               'season_highest_stage', sr.season_highest_stage,
               'season_best_ms', sr.season_best_ms,
               'season_clears', sr.season_clears
             )
           ),
           '[]'::jsonb
         )
    into v_season_rankings
    from (
      select
        c.id,
        c.name,
        c.class_id,
        c.level,
        c.power_score,
        greatest(0, least(40, coalesce((c.proof_tower->>'season_highest_stage')::int, 0))) as season_highest_stage,
        case
          when c.proof_tower ? 'season_best_ms' and jsonb_typeof(c.proof_tower->'season_best_ms') = 'number'
            then (c.proof_tower->>'season_best_ms')::int
          else null
        end as season_best_ms,
        greatest(0, coalesce((c.proof_tower->>'season_clears')::int, 0)) as season_clears,
        c.updated_at
      from public.characters c
      where c.room_code = v_caller.room_code
        and c.deleted_at is null
        and coalesce(c.is_gm, false) = false
        and coalesce(c.proof_tower->>'season_cycle_id', '') = v_cycle_id
        and greatest(0, least(40, coalesce((c.proof_tower->>'season_highest_stage')::int, 0))) >= 21
      order by
        greatest(0, least(40, coalesce((c.proof_tower->>'season_highest_stage')::int, 0))) desc,
        case
          when c.proof_tower ? 'season_best_ms' and jsonb_typeof(c.proof_tower->'season_best_ms') = 'number'
            then (c.proof_tower->>'season_best_ms')::int
          else null
        end asc nulls last,
        c.power_score desc,
        c.level desc,
        c.updated_at asc
      limit v_limit
    ) sr;

  return jsonb_build_object(
    'ok', true,
    'room_code', v_caller.room_code,
    'week_cycle_id', v_cycle_id,
    'season_affix_id', v_season_affix_id,
    'week_remaining_sec', v_rem_sec,
    'my_proof_tower', v_caller.proof_tower,
    'rankings', v_rankings,
    'season_rankings', v_season_rankings,
    'server_time', v_now
  );
end;
$$;

-- ----------------------------------------------------------------------------
-- 5) RPC: public.api_gm_action(text, text, jsonb) — C35 본문 100% 보존 + 증명의 탑 40단계 설정 지원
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
      v_summary := '증명의 탑 진행 기록 및 주간 시즌 기록을 초기화했습니다.';
    else
      v_pt_stage := greatest(0, least(40, coalesce((v_args->>'highest_stage')::int, 0)));
      v_pt_json := coalesce(v_char.proof_tower, '{}'::jsonb) || jsonb_build_object(
        'highest_stage', v_pt_stage,
        'best_highest_ms', case when v_pt_stage > 0 then coalesce((v_char.proof_tower->>'best_highest_ms')::int, 30000) else null end,
        'total_clears', greatest(v_pt_stage, coalesce((v_char.proof_tower->>'total_clears')::int, 0)),
        'last_weekly_cycle', v_char.proof_tower->>'last_weekly_cycle'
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
-- 6) RPC: public.api_health() — C35 본문 100% 보존 + C36 증명의 탑 심층(40층) 및 주간 변칙 시즌제 메타 반영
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
    'schema_version', '20270102120000_phase_c36_proof_tower_deep_40_and_weekly_affix_season',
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
  );
end;
$$;

-- ----------------------------------------------------------------------------
-- 7) 실행 권한 명시적 회수·부여 및 PostgREST 스키마 캐시 리로드
-- ----------------------------------------------------------------------------
revoke all on function public.resolve_proof_tower_season_affix_id(bigint) from public, anon, authenticated;

revoke all on function public.api_proof_tower_complete(text, integer, integer) from public;
revoke all on function public.api_proof_tower_claim_weekly(text) from public;
revoke all on function public.api_proof_tower_rankings(text, integer) from public;
revoke all on function public.api_gm_action(text, text, jsonb) from public;
revoke all on function public.api_health() from public;

grant execute on function public.api_proof_tower_complete(text, integer, integer) to anon, authenticated;
grant execute on function public.api_proof_tower_claim_weekly(text) to anon, authenticated;
grant execute on function public.api_proof_tower_rankings(text, integer) to anon, authenticated;
grant execute on function public.api_gm_action(text, text, jsonb) to anon, authenticated;
grant execute on function public.api_health() to anon, authenticated;

notify pgrst, 'reload schema';
