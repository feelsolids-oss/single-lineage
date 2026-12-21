-- ============================================================================
-- 20261221074500_level_cap_60.sql
-- 발트라 연대기 G2-1: 레벨 캡 Lv.60 확장 및 3구간 경험치·스탯 성장 곡선 서버 권위 정합성 반영
-- - 재실행 가능한 100% 멱등(Idempotent) SQL (2회 연속 실행 시 오류 0건)
-- - 모든 SECURITY DEFINER 함수는 SET search_path = public, extensions 고정
-- - characters / guilds 의 level(1..60) 및 stat_points(0..600) CHECK 제약조건 상향
-- - calc_level_exp_needed: Lv.1~40 기존 동결, Lv.41~50(+1%/lv), Lv.51~60(+7%/lv) 클라이언트 100% 일치
-- - calc_character_combat_stats: Lv.1~40(1.0x), Lv.41~50(1.6x), Lv.51~60(1.4x) 4클래스 스탯 배율 반영
-- - api_save_progress / api_party_distribute_exp: Lv.60 상한 확장 및 Lv.60 만렙 EXP=0 클램핑 반영
-- - GOWON 공유 프로젝트 내 타 앱 보호 테이블(8종)은 절대 건드리지 않음:
--   gowon_accounts, gowon_rankings, gowon_lounge_chats, gowon_monthly_entries,
--   gowon_monthly_claims, gowon_attendance_claims, user_coupons, eosa_players
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1) 레벨 및 스탯 포인트 관련 CHECK 제약조건 멱등 확장 (1..40 -> 1..60)
-- ----------------------------------------------------------------------------
alter table public.characters
  drop constraint if exists characters_level_check;

alter table public.characters
  add constraint characters_level_check
  check (level between 1 and 60);

alter table public.characters
  drop constraint if exists characters_stat_points_check;

alter table public.characters
  add constraint characters_stat_points_check
  check (stat_points between 0 and 600);

alter table public.guilds
  drop constraint if exists guilds_level_check;

alter table public.guilds
  add constraint guilds_level_check
  check (level between 1 and 60);

-- ----------------------------------------------------------------------------
-- 2) api_health: 스키마 버전 및 최대 레벨(60) · 최대 강화(30) 메타 노출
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
    'schema_version', '20261221074500_level_cap_60',
    'max_players', 20,
    'active_session_ttl_sec', 90,
    'heartbeat_interval_sec', 25,
    'shop_max_bulk_qty', 999,
    'max_enhance', 30,
    'max_level', 60
  );
end;
$$;

-- ----------------------------------------------------------------------------
-- 3) calc_level_exp_needed: Lv.1~60 3구간 요구 경험치 보조 함수 (levelCurve.js 100% 일치)
--    - [구간 1: Lv.1~40] floor(110 * lv^2.35 * (lv>=20 ? 1+(lv-19)*0.06 : 1))
--    - [구간 2: Lv.41~50] Lv.40 기준점(1,446,578)으로부터 레벨당 +1% 복리
--    - [구간 3: Lv.51~60] Lv.50 기준점(1,597,922)으로부터 레벨당 +7% 복리
-- ----------------------------------------------------------------------------
create or replace function public.calc_level_exp_needed(p_level integer)
returns bigint
language plpgsql
immutable
set search_path = public
as $$
declare
  v_lv integer := least(60, greatest(1, coalesce(p_level, 1)));
  v_exp40 bigint;
  v_exp50 bigint;
begin
  if v_lv <= 40 then
    return floor(
      110.0
      * power(v_lv::numeric, 2.35)
      * (case when v_lv >= 20 then 1.0 + (v_lv - 19)::numeric * 0.06 else 1.0 end)
    )::bigint;
  end if;

  v_exp40 := floor(110.0 * power(40::numeric, 2.35) * (1.0 + (40 - 19)::numeric * 0.06))::bigint;
  if v_lv <= 50 then
    return floor(v_exp40::numeric * power(1.01::numeric, v_lv - 40))::bigint;
  end if;

  v_exp50 := floor(v_exp40::numeric * power(1.01::numeric, 10))::bigint;
  return floor(v_exp50::numeric * power(1.07::numeric, v_lv - 50))::bigint;
end;
$$;

-- ----------------------------------------------------------------------------
-- 4) calc_character_combat_stats: Lv.1~60 3구간 스탯 배율(1.0x / 1.6x / 1.4x) 및
--    장착 장비 +0..+30 3구간(안전/도박/질주) 보너스 통합 산출
-- ----------------------------------------------------------------------------
create or replace function public.calc_character_combat_stats(p_character_id uuid)
returns table (
  atk integer,
  def integer,
  max_hp integer
)
language plpgsql
stable
set search_path = public
as $$
declare
  v_class text := 'knight';
  v_lv integer := 1;
  v_tier1_steps integer := 0;
  v_tier2_steps integer := 0;
  v_tier3_steps integer := 0;
  v_eff_units numeric := 0;
  v_atk integer := 18;
  v_def integer := 7;
  v_max_hp integer := 240;
  v_eq record;
  v_tpl_atk integer;
  v_tpl_def integer;
  v_tpl_hp integer;
  v_is_weapon boolean;
  v_enh integer;
  v_safe_steps integer;
  v_gamble_steps integer;
  v_sprint_steps integer;
begin
  select c.class_id, greatest(1, least(60, coalesce(c.level::int, 1)))
    into v_class, v_lv
    from public.characters c
   where c.id = p_character_id
   limit 1;

  if not found then
    return query select 18, 7, 240;
    return;
  end if;

  v_tier1_steps := greatest(0, least(v_lv, 40) - 1);
  v_tier2_steps := greatest(0, least(v_lv, 50) - 40);
  v_tier3_steps := greatest(0, least(v_lv, 60) - 50);
  v_eff_units := (v_tier1_steps::numeric * 1.0)
               + (v_tier2_steps::numeric * 1.6)
               + (v_tier3_steps::numeric * 1.4);

  if v_class = 'elf' then
    v_max_hp := floor(178.0 + v_eff_units * 20.0)::int;
    v_atk    := floor(15.0  + v_eff_units * 2.8)::int;
    v_def    := floor(4.0   + v_eff_units * 0.8)::int;
  elsif v_class = 'wizard' then
    v_max_hp := floor(156.0 + v_eff_units * 16.0)::int;
    v_atk    := floor(20.0  + v_eff_units * 3.5)::int;
    v_def    := floor(3.0   + v_eff_units * 0.65)::int;
  elsif v_class = 'dark' then
    v_max_hp := floor(194.0 + v_eff_units * 23.0)::int;
    v_atk    := floor(16.0  + v_eff_units * 3.1)::int;
    v_def    := floor(5.0   + v_eff_units * 0.85)::int;
  else
    v_max_hp := floor(240.0 + v_eff_units * 30.0)::int;
    v_atk    := floor(18.0  + v_eff_units * 3.2)::int;
    v_def    := floor(7.0   + v_eff_units * 1.1)::int;
  end if;

  for v_eq in
    select ci.item_id, ci.equip_slot, greatest(0, least(30, coalesce(ci.enhance::int, 0))) as enh
      from public.character_items ci
     where ci.character_id = p_character_id
       and ci.equipped = true
  loop
    v_tpl_atk := 0;
    v_tpl_def := 0;
    v_tpl_hp := 0;
    v_is_weapon := (coalesce(v_eq.equip_slot, '') = 'weapon');

    case v_eq.item_id
      -- 무기 17종 (data/items.json 기준)
      when 'wp_knight_1'    then v_tpl_atk := 20; v_tpl_def := 1;  v_tpl_hp := 30;  v_is_weapon := true;
      when 'wp_elf_1'       then v_tpl_atk := 15; v_tpl_def := 0;  v_tpl_hp := 0;   v_is_weapon := true;
      when 'wp_wiz_1'       then v_tpl_atk := 19; v_tpl_def := 0;  v_tpl_hp := 0;   v_is_weapon := true;
      when 'wp_dark_1'      then v_tpl_atk := 8;  v_tpl_def := 0;  v_tpl_hp := 0;   v_is_weapon := true;
      when 'wp_knight_2'    then v_tpl_atk := 43; v_tpl_def := 2;  v_tpl_hp := 70;  v_is_weapon := true;
      when 'wp_elf_2'       then v_tpl_atk := 30; v_tpl_def := 0;  v_tpl_hp := 0;   v_is_weapon := true;
      when 'wp_wiz_2'       then v_tpl_atk := 42; v_tpl_def := 1;  v_tpl_hp := 0;   v_is_weapon := true;
      when 'wp_dark_2'      then v_tpl_atk := 18; v_tpl_def := 0;  v_tpl_hp := 0;   v_is_weapon := true;
      when 'sword_oath'     then v_tpl_atk := 79; v_tpl_def := 4;  v_tpl_hp := 130; v_is_weapon := true;
      when 'wp_elf_3'       then v_tpl_atk := 57; v_tpl_def := 2;  v_tpl_hp := 0;   v_is_weapon := true;
      when 'wp_wiz_3'       then v_tpl_atk := 75; v_tpl_def := 2;  v_tpl_hp := 65;  v_is_weapon := true;
      when 'dual_obsidian'  then v_tpl_atk := 36; v_tpl_def := 1;  v_tpl_hp := 0;   v_is_weapon := true;
      when 'sword_judgment' then v_tpl_atk := 96; v_tpl_def := 6;  v_tpl_hp := 195; v_is_weapon := true;
      when 'sword_hellfire' then v_tpl_atk := 85; v_tpl_def := 4;  v_tpl_hp := 145; v_is_weapon := true;
      when 'bow_abyss'      then v_tpl_atk := 80; v_tpl_def := 3;  v_tpl_hp := 120; v_is_weapon := true;
      when 'staff_ember'    then v_tpl_atk := 92; v_tpl_def := 4;  v_tpl_hp := 110; v_is_weapon := true;
      when 'dual_thunder'   then v_tpl_atk := 58; v_tpl_def := 3;  v_tpl_hp := 125; v_is_weapon := true;
      -- 투구 6종
      when 'ar_helm_1'      then v_tpl_atk := 0;  v_tpl_def := 3;  v_tpl_hp := 18;  v_is_weapon := false;
      when 'ar_elfcap_1'    then v_tpl_atk := 0;  v_tpl_def := 2;  v_tpl_hp := 12;  v_is_weapon := false;
      when 'ar_hood_1'      then v_tpl_atk := 1;  v_tpl_def := 2;  v_tpl_hp := 0;   v_is_weapon := false;
      when 'ar_mask_1'      then v_tpl_atk := 1;  v_tpl_def := 2;  v_tpl_hp := 0;   v_is_weapon := false;
      when 'helm_warden'    then v_tpl_atk := 2;  v_tpl_def := 8;  v_tpl_hp := 55;  v_is_weapon := false;
      when 'helm_tomblord'  then v_tpl_atk := 8;  v_tpl_def := 19; v_tpl_hp := 160; v_is_weapon := false;
      -- 갑옷 7종
      when 'ar_chain_1'     then v_tpl_atk := 0;  v_tpl_def := 6;  v_tpl_hp := 35;  v_is_weapon := false;
      when 'ar_tunic_1'     then v_tpl_atk := 0;  v_tpl_def := 4;  v_tpl_hp := 24;  v_is_weapon := false;
      when 'ar_robe_1'      then v_tpl_atk := 1;  v_tpl_def := 3;  v_tpl_hp := 0;   v_is_weapon := false;
      when 'ar_leather_1'   then v_tpl_atk := 1;  v_tpl_def := 4;  v_tpl_hp := 25;  v_is_weapon := false;
      when 'armor_warden'   then v_tpl_atk := 2;  v_tpl_def := 14; v_tpl_hp := 90;  v_is_weapon := false;
      when 'ar_armor_hero'  then v_tpl_atk := 5;  v_tpl_def := 25; v_tpl_hp := 170; v_is_weapon := false;
      when 'armor_goldplate' then v_tpl_atk := 9; v_tpl_def := 38; v_tpl_hp := 290; v_is_weapon := false;
      -- 보조 장비 6종
      when 'ar_shield_1'    then v_tpl_atk := 0;  v_tpl_def := 5;  v_tpl_hp := 30;  v_is_weapon := false;
      when 'ar_cloak_1'     then v_tpl_atk := 0;  v_tpl_def := 3;  v_tpl_hp := 22;  v_is_weapon := false;
      when 'ar_mcloak_1'    then v_tpl_atk := 1;  v_tpl_def := 3;  v_tpl_hp := 0;   v_is_weapon := false;
      when 'ar_boots_1'     then v_tpl_atk := 1;  v_tpl_def := 3;  v_tpl_hp := 0;   v_is_weapon := false;
      when 'cloak_ward'     then v_tpl_atk := 2;  v_tpl_def := 10; v_tpl_hp := 70;  v_is_weapon := false;
      when 'ar_sub_hero'    then v_tpl_atk := 5;  v_tpl_def := 20; v_tpl_hp := 135; v_is_weapon := false;
      else
        if v_is_weapon then
          v_tpl_atk := 15;
        else
          v_tpl_def := 4;
          v_tpl_hp := 20;
        end if;
    end case;

    v_enh := v_eq.enh;
    v_atk := v_atk + v_tpl_atk;
    v_def := v_def + v_tpl_def;
    v_max_hp := v_max_hp + v_tpl_hp;

    if v_is_weapon then
      v_safe_steps   := least(v_enh, 6);
      v_gamble_steps := greatest(0, least(v_enh, 9) - 6);
      v_sprint_steps := greatest(0, v_enh - 9);
      v_atk    := v_atk + (v_safe_steps * 3) + (v_gamble_steps * 7) + (v_sprint_steps * 8);
      v_max_hp := v_max_hp + (v_gamble_steps * 20) + (v_sprint_steps * 24);
    else
      v_safe_steps   := least(v_enh, 4);
      v_gamble_steps := greatest(0, least(v_enh, 9) - 4);
      v_sprint_steps := greatest(0, v_enh - 9);
      v_def    := v_def + (v_safe_steps * 2) + (v_gamble_steps * 4) + (v_sprint_steps * 5);
      v_max_hp := v_max_hp + (v_safe_steps * 14) + (v_gamble_steps * 14) + (v_sprint_steps * 18);
    end if;
  end loop;

  return query select greatest(1, v_atk), greatest(0, v_def), greatest(1, v_max_hp);
end;
$$;

-- ----------------------------------------------------------------------------
-- 5) api_party_distribute_exp: Lv.60 상한 확장, 3구간 요구 경험치 레벨업 및
--    만렙(Lv.60) 도달 시 잔여 EXP=0 클램핑 + 레벨업 시 서버 권위 max_hp/hp 동기화
-- ----------------------------------------------------------------------------
create or replace function public.api_party_distribute_exp(
  p_session_token text,
  p_base_exp integer,
  p_monster_id text default null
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
  v_party public.parties%rowtype;
  v_clean_monster text := nullif(trim(coalesce(p_monster_id, '')), '');
  v_member_ids uuid[];
  v_member_count int := 0;
  v_bonus_pct int := 100;
  v_share_exp bigint := 0;
  v_member record;
  v_new_level smallint;
  v_new_exp bigint;
  v_applied_exp bigint;
  v_needed bigint;
  v_enhance_sum int;
  v_new_power int;
  v_st record;
  v_distributions jsonb := '[]'::jsonb;
  v_now timestamptz := now();
begin
  if v_token = '' then
    return jsonb_build_object('ok', false, 'code', 'INVALID_SESSION', 'error', 'Invalid or expired session token');
  end if;

  if p_base_exp is null or p_base_exp <= 0 then
    return jsonb_build_object('ok', false, 'code', 'INVALID_EXP', 'error', 'p_base_exp must be a positive integer');
  end if;

  if p_base_exp > 100000 then
    return jsonb_build_object('ok', false, 'code', 'EXP_CAP_EXCEEDED', 'error', 'p_base_exp exceeds maximum allowed single-kill cap (100000)');
  end if;

  if v_clean_monster is not null and char_length(v_clean_monster) > 64 then
    return jsonb_build_object('ok', false, 'code', 'INVALID_MONSTER_ID', 'error', 'p_monster_id is too long');
  end if;

  v_token_hash := encode(extensions.digest(convert_to(v_token, 'UTF8'), 'sha256'), 'hex');

  select c.id, c.room_code, c.name
    into v_caller
    from public.sessions s
    join public.characters c on c.id = s.character_id
   where s.token_hash = v_token_hash
     and s.expires_at > v_now
     and c.deleted_at is null
   limit 1;

  if not found then
    return jsonb_build_object('ok', false, 'code', 'INVALID_SESSION', 'error', 'Invalid or expired session token');
  end if;

  select p.*
    into v_party
    from public.party_members pm
    join public.parties p on p.id = pm.party_id
   where pm.character_id = v_caller.id
     and pm.status = 'joined'
     and p.status = 'active'
     for update of p;

  if not found then
    return jsonb_build_object('ok', false, 'code', 'NOT_IN_PARTY', 'error', 'Caller is not in an active party');
  end if;

  select array_agg(c.id order by c.id asc)
    into v_member_ids
    from public.party_members pm
    join public.characters c on c.id = pm.character_id
   where pm.party_id = v_party.id
     and pm.status = 'joined'
     and c.deleted_at is null;

  v_member_count := coalesce(array_length(v_member_ids, 1), 0);

  if v_member_count < 1 or v_member_count > 4 then
    return jsonb_build_object('ok', false, 'code', 'INVALID_PARTY_SIZE', 'member_count', v_member_count);
  end if;

  v_bonus_pct := 100 + (v_member_count - 1) * 10;
  v_share_exp := greatest(
    1::bigint,
    floor(((p_base_exp::numeric * v_bonus_pct::numeric) / 100.0) / v_member_count::numeric)::bigint
  );

  for v_member in
    select c.*
      from public.characters c
     where c.id = any(v_member_ids)
       and c.deleted_at is null
     order by c.id asc
       for update
  loop
    v_new_level := least(60, greatest(1, coalesce(v_member.level, 1)))::smallint;
    v_new_exp := greatest(0::bigint, coalesce(v_member.exp, 0));

    if v_new_level >= 60 then
      v_new_level := 60;
      v_new_exp := 0;
      v_applied_exp := 0;
    else
      v_applied_exp := v_share_exp;
      v_new_exp := v_new_exp + v_share_exp;

      loop
        exit when v_new_level >= 60;
        v_needed := public.calc_level_exp_needed(v_new_level::integer);
        exit when v_new_exp < v_needed;
        v_new_exp := v_new_exp - v_needed;
        v_new_level := (v_new_level + 1)::smallint;
      end loop;

      if v_new_level >= 60 then
        v_new_level := 60;
        v_new_exp := 0;
      end if;
    end if;

    select coalesce(sum(ci.enhance), 0)::int
      into v_enhance_sum
      from public.character_items ci
     where ci.character_id = v_member.id
       and ci.equipped = true;

    v_new_power := (v_new_level::int * 120) + (v_enhance_sum * 45);

    update public.characters
       set level = v_new_level,
           exp = v_new_exp,
           power_score = v_new_power,
           updated_at = v_now
     where id = v_member.id;

    if v_new_level > v_member.level then
      select * into v_st from public.calc_character_combat_stats(v_member.id);
      update public.characters
         set max_hp = greatest(1, coalesce(v_st.max_hp, 240)),
             hp = greatest(1, coalesce(v_st.max_hp, 240))
       where id = v_member.id;
    end if;

    v_distributions := v_distributions || jsonb_build_array(
      jsonb_build_object(
        'character_id', v_member.id,
        'name', v_member.name,
        'before_level', v_member.level,
        'before_exp', v_member.exp,
        'gained_exp', v_applied_exp,
        'exp_share', v_share_exp,
        'after_level', v_new_level,
        'after_exp', v_new_exp,
        'power_score', v_new_power
      )
    );
  end loop;

  insert into public.audit_log (rpc_name, actor_character_id, payload, ok)
  values (
    'api_party_distribute_exp',
    v_caller.id,
    jsonb_build_object(
      'party_id', v_party.id,
      'monster_id', v_clean_monster,
      'base_exp', p_base_exp,
      'member_count', v_member_count,
      'bonus_pct', v_bonus_pct,
      'exp_per_member', v_share_exp
    ),
    true
  );

  return jsonb_build_object(
    'ok', true,
    'party_id', v_party.id,
    'monster_id', v_clean_monster,
    'base_exp', p_base_exp,
    'member_count', v_member_count,
    'bonus_pct', v_bonus_pct,
    'exp_per_member', v_share_exp,
    'distributions', v_distributions
  );
end;
$$;

-- ----------------------------------------------------------------------------
-- 6) api_save_progress: level 허용 범위를 1..60으로 확장, 만렙(Lv.60) 도달 시
--    EXP=0 클램핑, items.enhance(0..30) 및 서버 권위 전투 스탯·전투력 재계산 유지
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
  v_char_id uuid;
  v_char public.characters%rowtype;
  v_cur_alignment int := 500;

  v_new_level smallint;
  v_new_exp bigint;
  v_new_cur bigint;
  v_new_warehouse_cur bigint;
  v_new_stat_points smallint;
  v_new_last_map text;
  v_new_zone_id text;
  v_new_last_x int;
  v_new_last_y int;
  v_new_hp int;
  v_new_max_hp int;
  v_new_client_prefs jsonb;
  v_new_alignment int;
  v_new_power_score int;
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
     and s.expires_at > now()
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

  select coalesce(a.alignment_score, a.value, 500)
    into v_cur_alignment
    from public.alignments a
   where a.character_id = v_char.id;
  v_cur_alignment := coalesce(v_cur_alignment, 500);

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

  -- 1) 화이트리스트 외 키는 전부 무시하고 rejected에 기록 (power_score 위조 차단 유지)
  for v_key in select jsonb_object_keys(p_patch)
  loop
    if v_key not in (
      'level', 'exp', 'cur', 'warehouse_cur',
      'last_map', 'zone_id', 'last_x', 'last_y', 'stat_points',
      'hp', 'max_hp', 'alignment', 'items', 'client_prefs'
    ) then
      v_rejected := array_append(v_rejected, v_key);
    end if;
  end loop;

  -- 2) level 검증: 1..60 범위 및 단조 비감소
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

  -- 3) exp 검증 (Lv.60 구간 요구치 ~3.14M 및 대량 정산 대응, 만렙 도달 시 0 클램핑)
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

  -- 4) cur / warehouse_cur 검증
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

  -- 5) last_map / zone_id 양방향 정합 검증
  if p_patch ? 'last_map' then
    if jsonb_typeof(p_patch->'last_map') = 'string'
       and char_length(trim(p_patch->>'last_map')) between 1 and 32 then
      v_new_last_map := trim(p_patch->>'last_map');
      v_new_zone_id := v_new_last_map;
      v_accepted := array_append(v_accepted, 'last_map');
    else
      v_rejected := array_append(v_rejected, 'last_map');
    end if;
  end if;

  if p_patch ? 'zone_id' then
    if jsonb_typeof(p_patch->'zone_id') = 'string'
       and char_length(trim(p_patch->>'zone_id')) between 1 and 32 then
      v_new_zone_id := trim(p_patch->>'zone_id');
      if not (p_patch ? 'last_map') then
        v_new_last_map := v_new_zone_id;
      end if;
      v_accepted := array_append(v_accepted, 'zone_id');
    else
      v_rejected := array_append(v_rejected, 'zone_id');
    end if;
  end if;

  -- 6) last_x / last_y 검증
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

  -- 7) stat_points 검증: 0..600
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

  -- 8) alignment 검증: 0..1000
  if p_patch ? 'alignment' then
    begin
      if jsonb_typeof(p_patch->'alignment') = 'number' then
        v_tmp_int := round((p_patch->>'alignment')::numeric)::int;
        if v_tmp_int between 0 and 1000 then
          v_new_alignment := v_tmp_int;
          insert into public.alignments (character_id, value, alignment_score, updated_at)
          values (v_char.id, v_new_alignment, v_new_alignment, now())
          on conflict (character_id)
          do update set
            value = excluded.value,
            alignment_score = excluded.alignment_score,
            updated_at = now();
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

  -- 9) client_prefs 검증: jsonb object (8192바이트 이하)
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

  -- 9-B) hp / max_hp 패치 입력 검증 (Lv.60 +30 고강화 최대 체력 수용)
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

  -- 10) items 검증 및 원자적 교체 (enhance 0..30 허용)
  if p_patch ? 'items' then
    begin
      if jsonb_typeof(p_patch->'items') <> 'array'
         or jsonb_array_length(p_patch->'items') > 150 then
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
          v_item_bag_slot := case
            when v_elem ? 'bag_slot' and jsonb_typeof(v_elem->'bag_slot') <> 'null'
              then (v_elem->>'bag_slot')::int
            else null
          end;

          if v_item_id = '' or char_length(v_item_id) > 64 then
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

          if v_item_equip_slot is not null and v_item_equip_slot not in ('weapon', 'helm', 'armor', 'sub') then
            v_items_valid := false;
            exit;
          end if;

          if v_item_bag_slot is not null and (v_item_bag_slot < 0 or v_item_bag_slot > 199) then
            v_items_valid := false;
            exit;
          end if;

          if v_item_equipped then
            if v_item_equip_slot is null or v_item_equip_slot = any(v_seen_equip_slots) then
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
        v_item_bag_slot := case
          when v_elem ? 'bag_slot' and jsonb_typeof(v_elem->'bag_slot') <> 'null'
            then (v_elem->>'bag_slot')::int
          else null
        end;
        v_item_durability := least(greatest(coalesce((v_elem->>'durability')::int, 100), 0), 200);
        v_item_bound := coalesce((v_elem->>'bound')::boolean, false);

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
          v_item_enhance::smallint,
          v_item_qty,
          v_item_bag_slot::smallint,
          v_item_equip_slot,
          v_item_equipped,
          v_item_durability::smallint,
          v_item_bound
        );
      end loop;

      v_accepted := array_append(v_accepted, 'items');
    else
      v_rejected := array_append(v_rejected, 'items');
    end if;
  end if;

  -- 11) level 선반영 후 서버 권위 max_hp / hp / power_score 계산
  update public.characters
     set level = v_new_level
   where id = v_char.id;

  select * into v_st from public.calc_character_combat_stats(v_char.id);
  v_new_max_hp := greatest(1, coalesce(v_st.max_hp, 240));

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
         updated_at = now()
   where id = v_char.id;

  if v_new_level <> v_char.level
     or v_new_cur <> v_char.cur
     or v_new_warehouse_cur <> v_char.warehouse_cur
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
          'power_score', v_char.power_score
        ),
        'after', jsonb_build_object(
          'level', v_new_level,
          'exp', v_new_exp,
          'cur', v_new_cur,
          'warehouse_cur', v_new_warehouse_cur,
          'power_score', v_new_power_score
        ),
        'accepted', to_jsonb(v_accepted),
        'rejected', to_jsonb(v_rejected)
      ),
      true
    );
  end if;

  return jsonb_build_object(
    'ok', true,
    'accepted', to_jsonb(v_accepted),
    'rejected', to_jsonb(v_rejected),
    'server_state', jsonb_build_object(
      'level', v_new_level,
      'exp', v_new_exp,
      'cur', v_new_cur,
      'warehouse_cur', v_new_warehouse_cur,
      'stat_points', v_new_stat_points,
      'alignment', v_new_alignment,
      'last_map', v_new_last_map,
      'zone_id', v_new_zone_id,
      'last_x', v_new_last_x,
      'last_y', v_new_last_y,
      'hp', v_new_hp,
      'max_hp', v_new_max_hp,
      'power_score', v_new_power_score
    )
  );
end;
$$;

-- ----------------------------------------------------------------------------
-- 7) 함수 실행 권한 정리 (PUBLIC 회수 -> 공개 RPC만 anon, authenticated 부여)
-- ----------------------------------------------------------------------------
revoke all on function public.api_health() from public;
revoke all on function public.api_party_distribute_exp(text, integer, text) from public;
revoke all on function public.api_save_progress(text, jsonb) from public;
revoke all on function public.calc_level_exp_needed(integer) from public, anon, authenticated;
revoke all on function public.calc_character_combat_stats(uuid) from public, anon, authenticated;

grant execute on function public.api_health() to anon, authenticated;
grant execute on function public.api_party_distribute_exp(text, integer, text) to anon, authenticated;
grant execute on function public.api_save_progress(text, jsonb) to anon, authenticated;

-- ----------------------------------------------------------------------------
-- 8) PostgREST 스키마 캐시 즉시 리로드
-- ----------------------------------------------------------------------------
notify pgrst, 'reload schema';
