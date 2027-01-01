-- ============================================================================
-- 20270101030000_phase_c18_affix_persistence_across_all_rpcs.sql
-- Phase C18: 감정 접두 옵션(affix_id: 흡혈의·맹렬한·예리한 등 8종) 전 경로 영속 보존 및 220슬롯 통일
--   1) guild_warehouse_items / mail_items / trade_items 에 affix_id 컬럼(멱등 ADD COLUMN IF NOT EXISTS) 및 8종 CHECK 제약 추가 (신규 테이블 0건)
--   2) api_craft_item: 반환 items / warehouse JSONB 에 affix_id 포함 + 인벤토리 상한 150 -> 220 상향
--   3) api_shop_buy: 인벤토리 상한 150 -> 220 상향 (창고+가방 150건 초과 시 상점 구매 차단 해소)
--   4) api_guild_warehouse_deposit / api_guild_warehouse_list / api_guild_warehouse_withdraw:
--      공용 창고 입고·목록·출고 전 과정에서 장비 affix_id 100% 보존 및 동일 강화 장비 정밀 식별 지원
--   5) api_mail_send / api_mail_list / api_mail_read / api_mail_claim:
--      에스크로 우편 첨부·목록·열람·수령 전 과정에서 장비 affix_id 100% 보존
--   6) api_trade_set_offer / api_trade_get_state:
--      1:1 거래 제시 등록 시 affix_id 기록·정밀 식별 및 거래창 상대/본인 제시 목록에 affix_id 실시간 노출
--   7) api_health: Phase C18 스키마 버전 및 affix_social_transfer_preserved 메타 노출 (C1~C16 메타 100% 보존)
--
-- [공유 Supabase 불가침 및 멱등성 선언]
-- - 타 앱 보호 테이블 8종은 조회·수정·삭제·권한 변경을 일절 수행하지 않는다.
-- - 신규 테이블 생성 0건, 모든 DDL/함수는 100% 멱등(ADD COLUMN IF NOT EXISTS / DROP CONSTRAINT IF EXISTS / CREATE OR REPLACE).
-- - 모든 SECURITY DEFINER 함수는 SET search_path = public, extensions 를 명시한다.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 0) 소셜 아이템 이동 테이블 3종 affix_id 컬럼 및 8종 CHECK 제약 추가 (멱등)
-- ----------------------------------------------------------------------------
alter table public.guild_warehouse_items
  add column if not exists affix_id text default null;

alter table public.guild_warehouse_items
  drop constraint if exists guild_warehouse_items_affix_id_check;

alter table public.guild_warehouse_items
  add constraint guild_warehouse_items_affix_id_check
  check (
    affix_id is null
    or affix_id in (
      'keen',
      'fierce',
      'sturdy',
      'vital',
      'arcane',
      'vampiric',
      'avarice',
      'warding'
    )
  );

alter table public.mail_items
  add column if not exists affix_id text default null;

alter table public.mail_items
  drop constraint if exists mail_items_affix_id_check;

alter table public.mail_items
  add constraint mail_items_affix_id_check
  check (
    affix_id is null
    or affix_id in (
      'keen',
      'fierce',
      'sturdy',
      'vital',
      'arcane',
      'vampiric',
      'avarice',
      'warding'
    )
  );

alter table public.trade_items
  add column if not exists affix_id text default null;

alter table public.trade_items
  drop constraint if exists trade_items_affix_id_check;

alter table public.trade_items
  add constraint trade_items_affix_id_check
  check (
    affix_id is null
    or affix_id in (
      'keen',
      'fierce',
      'sturdy',
      'vital',
      'arcane',
      'vampiric',
      'avarice',
      'warding'
    )
  );

-- ----------------------------------------------------------------------------
-- 1) api_health: Phase C18 스키마 버전 및 감정 옵션 전 경로 보존 메타 노출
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
    'schema_version', '20270101030000_phase_c18_affix_persistence_across_all_rpcs',
    'max_players', 20,
    'active_session_ttl_sec', 90,
    'heartbeat_interval_sec', 25,
    'social_snapshot_readonly', true,
    'single_active_session_enforced', true,
    'trade_stale_save_guard', true,
    'affix_social_transfer_preserved', true,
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
-- 2) api_craft_item: 반환 items/warehouse 에 affix_id 포함 + 수용 상한 220 통일
-- ----------------------------------------------------------------------------
create or replace function public.api_craft_item(
  p_session_token text,
  p_recipe_id text,
  p_qty integer default 1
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
  v_recipe_id text := trim(coalesce(p_recipe_id, ''));
  v_result_item_id text;
  v_unit_result_qty integer := 1;
  v_unit_cronia_cost bigint := 0;
  v_stackable boolean := false;
  v_equip_slot text := null;
  v_materials jsonb := '[]'::jsonb;
  v_max_craft_qty integer := 99;
  v_max_stack integer := 9999;
  v_max_total_rows integer := 220;
  v_output_qty integer;
  v_total_cost bigint;
  v_mat jsonb;
  v_mat_id text;
  v_mat_unit_qty integer;
  v_mat_req_qty integer;
  v_mat_owned_qty integer;
  v_mat_row_cnt integer;
  v_freed_rows integer := 0;
  v_freed_slots smallint[] := array[]::smallint[];
  v_total_rows integer := 0;
  v_existing_out record;
  v_has_existing_out boolean := false;
  v_free_slot smallint := null;
  v_remain_deduct integer;
  v_ci record;
  v_new_cur bigint;
  v_granted_row_id bigint;
  v_items jsonb := '[]'::jsonb;
  v_warehouse jsonb := '[]'::jsonb;
begin
  if v_token = '' then
    return jsonb_build_object('ok', false, 'code', 'INVALID_SESSION', 'error', '세션이 만료되었거나 유효하지 않습니다.');
  end if;

  if v_recipe_id = '' or v_recipe_id !~ '^[a-z0-9_]+$' then
    return jsonb_build_object('ok', false, 'code', 'INVALID_RECIPE', 'error', '유효하지 않은 제작 레시피입니다.');
  end if;

  if p_qty is null or p_qty < 1 or p_qty > v_max_craft_qty then
    return jsonb_build_object(
      'ok', false,
      'code', 'INVALID_QTY',
      'max_qty', v_max_craft_qty,
      'error', '제작 수량은 1~99 사이여야 합니다.'
    );
  end if;

  case v_recipe_id
    when 'recipe_craft_sword_ashforged' then
      v_result_item_id := 'craft_sword_ashforged';
      v_unit_result_qty := 1;
      v_unit_cronia_cost := 8500;
      v_stackable := false;
      v_equip_slot := 'weapon';
      v_materials := '[{"item_id":"ash_iron_ore","qty":12},{"item_id":"ancient_bone_shard","qty":6},{"item_id":"hellfire_ember","qty":2}]'::jsonb;
    when 'recipe_craft_bow_ironwood' then
      v_result_item_id := 'craft_bow_ironwood';
      v_unit_result_qty := 1;
      v_unit_cronia_cost := 8500;
      v_stackable := false;
      v_equip_slot := 'weapon';
      v_materials := '[{"item_id":"mutated_beast_hide","qty":12},{"item_id":"ash_iron_ore","qty":6},{"item_id":"hellfire_ember","qty":2}]'::jsonb;
    when 'recipe_craft_staff_ashbone' then
      v_result_item_id := 'craft_staff_ashbone';
      v_unit_result_qty := 1;
      v_unit_cronia_cost := 8500;
      v_stackable := false;
      v_equip_slot := 'weapon';
      v_materials := '[{"item_id":"ancient_bone_shard","qty":10},{"item_id":"arcane_parchment_scrap","qty":4},{"item_id":"hellfire_ember","qty":2}]'::jsonb;
    when 'recipe_craft_dual_fangblade' then
      v_result_item_id := 'craft_dual_fangblade';
      v_unit_result_qty := 1;
      v_unit_cronia_cost := 8500;
      v_stackable := false;
      v_equip_slot := 'weapon';
      v_materials := '[{"item_id":"mutated_beast_hide","qty":10},{"item_id":"ancient_bone_shard","qty":6},{"item_id":"hellfire_ember","qty":2}]'::jsonb;
    when 'recipe_craft_helm_ashguard' then
      v_result_item_id := 'craft_helm_ashguard';
      v_unit_result_qty := 1;
      v_unit_cronia_cost := 6200;
      v_stackable := false;
      v_equip_slot := 'helm';
      v_materials := '[{"item_id":"ash_iron_ore","qty":10},{"item_id":"mutated_beast_hide","qty":8},{"item_id":"ancient_bone_shard","qty":4}]'::jsonb;
    when 'recipe_craft_armor_hellforged' then
      v_result_item_id := 'craft_armor_hellforged';
      v_unit_result_qty := 1;
      v_unit_cronia_cost := 7600;
      v_stackable := false;
      v_equip_slot := 'armor';
      v_materials := '[{"item_id":"ash_iron_ore","qty":14},{"item_id":"mutated_beast_hide","qty":10},{"item_id":"hellfire_ember","qty":3}]'::jsonb;
    when 'recipe_craft_sub_boneward' then
      v_result_item_id := 'craft_sub_boneward';
      v_unit_result_qty := 1;
      v_unit_cronia_cost := 6500;
      v_stackable := false;
      v_equip_slot := 'sub';
      v_materials := '[{"item_id":"ancient_bone_shard","qty":10},{"item_id":"ash_iron_ore","qty":8},{"item_id":"mutated_beast_hide","qty":6}]'::jsonb;
    when 'recipe_craft_sub_ember_talisman' then
      v_result_item_id := 'craft_sub_ember_talisman';
      v_unit_result_qty := 1;
      v_unit_cronia_cost := 7200;
      v_stackable := false;
      v_equip_slot := 'sub';
      v_materials := '[{"item_id":"hellfire_ember","qty":3},{"item_id":"ancient_bone_shard","qty":6},{"item_id":"star_iron","qty":2}]'::jsonb;
    when 'recipe_tome_ironwall_roar' then
      v_result_item_id := 'tome_ironwall_roar';
      v_unit_result_qty := 1;
      v_unit_cronia_cost := 12000;
      v_stackable := true;
      v_equip_slot := null;
      v_materials := '[{"item_id":"arcane_parchment_scrap","qty":12},{"item_id":"ash_iron_ore","qty":8},{"item_id":"hellfire_ember","qty":2}]'::jsonb;
    when 'recipe_tome_spirit_pierce_arrow' then
      v_result_item_id := 'tome_spirit_pierce_arrow';
      v_unit_result_qty := 1;
      v_unit_cronia_cost := 12000;
      v_stackable := true;
      v_equip_slot := null;
      v_materials := '[{"item_id":"arcane_parchment_scrap","qty":12},{"item_id":"mutated_beast_hide","qty":8},{"item_id":"hellfire_ember","qty":2}]'::jsonb;
    when 'recipe_tome_holy_light_judgment' then
      v_result_item_id := 'tome_holy_light_judgment';
      v_unit_result_qty := 1;
      v_unit_cronia_cost := 13500;
      v_stackable := true;
      v_equip_slot := null;
      v_materials := '[{"item_id":"arcane_parchment_scrap","qty":14},{"item_id":"ancient_bone_shard","qty":8},{"item_id":"hellfire_ember","qty":3}]'::jsonb;
    when 'recipe_tome_abyss_fang' then
      v_result_item_id := 'tome_abyss_fang';
      v_unit_result_qty := 1;
      v_unit_cronia_cost := 12000;
      v_stackable := true;
      v_equip_slot := null;
      v_materials := '[{"item_id":"arcane_parchment_scrap","qty":12},{"item_id":"ancient_bone_shard","qty":6},{"item_id":"mutated_beast_hide","qty":6},{"item_id":"hellfire_ember","qty":2}]'::jsonb;
    when 'recipe_refine_star_iron' then
      v_result_item_id := 'star_iron';
      v_unit_result_qty := 1;
      v_unit_cronia_cost := 1200;
      v_stackable := true;
      v_equip_slot := null;
      v_materials := '[{"item_id":"ash_iron_ore","qty":6},{"item_id":"hellfire_ember","qty":1}]'::jsonb;
    when 'craft_bonecarved_greatsword' then
      v_result_item_id := 'bonecarved_greatsword';
      v_unit_result_qty := 1;
      v_unit_cronia_cost := 14500;
      v_stackable := false;
      v_equip_slot := 'weapon';
      v_materials := '[{"item_id":"abyssal_bone_shard","qty":6},{"item_id":"star_iron","qty":3},{"item_id":"ash_iron_ore","qty":10},{"item_id":"hellfire_ember","qty":2}]'::jsonb;
    when 'craft_bonecarved_longbow' then
      v_result_item_id := 'bonecarved_longbow';
      v_unit_result_qty := 1;
      v_unit_cronia_cost := 14500;
      v_stackable := false;
      v_equip_slot := 'weapon';
      v_materials := '[{"item_id":"abyssal_bone_shard","qty":6},{"item_id":"star_iron","qty":3},{"item_id":"mutated_beast_hide","qty":10},{"item_id":"hellfire_ember","qty":2}]'::jsonb;
    when 'craft_wraithbone_staff' then
      v_result_item_id := 'wraithbone_staff';
      v_unit_result_qty := 1;
      v_unit_cronia_cost := 14500;
      v_stackable := false;
      v_equip_slot := 'weapon';
      v_materials := '[{"item_id":"abyssal_bone_shard","qty":6},{"item_id":"star_iron","qty":3},{"item_id":"arcane_parchment_scrap","qty":6},{"item_id":"hellfire_ember","qty":2}]'::jsonb;
    when 'craft_shadowbone_twinblade' then
      v_result_item_id := 'shadowbone_twinblade';
      v_unit_result_qty := 1;
      v_unit_cronia_cost := 14500;
      v_stackable := false;
      v_equip_slot := 'weapon';
      v_materials := '[{"item_id":"abyssal_bone_shard","qty":6},{"item_id":"star_iron","qty":3},{"item_id":"mutated_beast_hide","qty":8},{"item_id":"ancient_bone_shard","qty":6}]'::jsonb;
    when 'craft_ancient_skull_helm' then
      v_result_item_id := 'ancient_skull_helm';
      v_unit_result_qty := 1;
      v_unit_cronia_cost := 11800;
      v_stackable := false;
      v_equip_slot := 'helm';
      v_materials := '[{"item_id":"abyssal_bone_shard","qty":5},{"item_id":"star_iron","qty":2},{"item_id":"ancient_bone_shard","qty":8},{"item_id":"ash_iron_ore","qty":8}]'::jsonb;
    when 'craft_ancient_bone_armor' then
      v_result_item_id := 'ancient_bone_armor';
      v_unit_result_qty := 1;
      v_unit_cronia_cost := 13800;
      v_stackable := false;
      v_equip_slot := 'armor';
      v_materials := '[{"item_id":"abyssal_bone_shard","qty":7},{"item_id":"star_iron","qty":3},{"item_id":"mutated_beast_hide","qty":8},{"item_id":"hellfire_ember","qty":2}]'::jsonb;
    when 'craft_arcane_leap_scroll' then
      v_result_item_id := 'arcane_leap_scroll';
      v_unit_result_qty := 1;
      v_unit_cronia_cost := 9500;
      v_stackable := true;
      v_equip_slot := null;
      v_materials := '[{"item_id":"abyssal_bone_shard","qty":3},{"item_id":"arcane_parchment_scrap","qty":6},{"item_id":"star_iron","qty":1},{"item_id":"hellfire_ember","qty":1}]'::jsonb;
    when 'craft_wyrmscale_crest_helm' then
      v_result_item_id := 'wyrmscale_crest_helm';
      v_unit_result_qty := 1;
      v_unit_cronia_cost := 24000;
      v_stackable := false;
      v_equip_slot := 'helm';
      v_materials := '[{"item_id":"black_wyrm_scale","qty":8},{"item_id":"star_iron","qty":4},{"item_id":"hellfire_ember","qty":4},{"item_id":"ancient_dragon_relic","qty":4}]'::jsonb;
    when 'craft_wyrmscale_plate_armor' then
      v_result_item_id := 'wyrmscale_plate_armor';
      v_unit_result_qty := 1;
      v_unit_cronia_cost := 32000;
      v_stackable := false;
      v_equip_slot := 'armor';
      v_materials := '[{"item_id":"black_wyrm_scale","qty":12},{"item_id":"archwyrm_flame_heart","qty":1},{"item_id":"star_iron","qty":5},{"item_id":"hellfire_ember","qty":5}]'::jsonb;
    when 'craft_archwyrm_heart_aegis' then
      v_result_item_id := 'archwyrm_heart_aegis';
      v_unit_result_qty := 1;
      v_unit_cronia_cost := 28000;
      v_stackable := false;
      v_equip_slot := 'sub';
      v_materials := '[{"item_id":"black_wyrm_scale","qty":10},{"item_id":"archwyrm_flame_heart","qty":1},{"item_id":"star_iron","qty":4},{"item_id":"ancient_dragon_relic","qty":4}]'::jsonb;
    else
      return jsonb_build_object('ok', false, 'code', 'INVALID_RECIPE', 'error', '존재하지 않는 제작 레시피입니다.');
  end case;

  if (not v_stackable) and p_qty <> 1 then
    return jsonb_build_object(
      'ok', false,
      'code', 'NON_STACKABLE_MULTI_QTY',
      'max_qty', 1,
      'error', '장비 아이템은 1회 1개씩만 제작할 수 있습니다.'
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
    return jsonb_build_object('ok', false, 'code', 'INVALID_SESSION', 'error', '캐릭터를 찾을 수 없습니다.');
  end if;

  perform 1
    from public.character_items ci
   where ci.character_id = v_char.id
   order by ci.id asc
     for update;

  v_output_qty := v_unit_result_qty * p_qty;
  v_total_cost := v_unit_cronia_cost * p_qty::bigint;

  if v_char.cur < v_total_cost then
    return jsonb_build_object(
      'ok', false,
      'code', 'INSUFFICIENT_CRONIA',
      'cur', v_char.cur,
      'required_cur', v_total_cost,
      'error', '제작에 필요한 크로니아가 부족합니다.'
    );
  end if;

  for v_mat in select jsonb_array_elements(v_materials)
  loop
    v_mat_id := v_mat->>'item_id';
    v_mat_unit_qty := (v_mat->>'qty')::int;
    v_mat_req_qty := v_mat_unit_qty * p_qty;

    select coalesce(sum(ci.qty), 0)::int,
           count(*)::int
      into v_mat_owned_qty, v_mat_row_cnt
      from public.character_items ci
     where ci.character_id = v_char.id
       and ci.equipped = false
       and coalesce(ci.bag_slot, 0) < 100
       and ci.item_id = v_mat_id;

    if v_mat_owned_qty < v_mat_req_qty then
      return jsonb_build_object(
        'ok', false,
        'code', 'INSUFFICIENT_MATERIALS',
        'missing_item_id', v_mat_id,
        'required_qty', v_mat_req_qty,
        'owned_qty', v_mat_owned_qty,
        'error', '제작에 필요한 재료가 부족합니다.'
      );
    end if;

    if v_mat_owned_qty = v_mat_req_qty and v_mat_row_cnt > 0 then
      v_freed_rows := v_freed_rows + v_mat_row_cnt;
      select coalesce(array_agg(ci.bag_slot), array[]::smallint[])
        into v_freed_slots
        from (
          select unnest(v_freed_slots) as bag_slot
          union
          select ci2.bag_slot
            from public.character_items ci2
           where ci2.character_id = v_char.id
             and ci2.equipped = false
             and ci2.bag_slot is not null
             and ci2.bag_slot < 100
             and ci2.item_id = v_mat_id
        ) ci;
    end if;
  end loop;

  select count(*)::int
    into v_total_rows
    from public.character_items ci
   where ci.character_id = v_char.id;

  if v_stackable then
    select ci.id, ci.qty, ci.bag_slot
      into v_existing_out
      from public.character_items ci
     where ci.character_id = v_char.id
       and ci.equipped = false
       and coalesce(ci.bag_slot, 0) < 100
       and ci.item_id = v_result_item_id
     order by ci.bag_slot asc nulls last, ci.id asc
     limit 1;

    v_has_existing_out := found;
    if v_has_existing_out then
      if (v_existing_out.qty + v_output_qty) > v_max_stack then
        return jsonb_build_object(
          'ok', false,
          'code', 'STACK_CAP_EXCEEDED',
          'current_qty', v_existing_out.qty,
          'max_stack', v_max_stack,
          'error', '보유 가능한 최대 중첩 수량(9,999개)을 초과합니다.'
        );
      end if;
    else
      if (v_total_rows - v_freed_rows + 1) > v_max_total_rows then
        return jsonb_build_object('ok', false, 'code', 'INVENTORY_FULL', 'error', '가방 여유 공간이 부족합니다.');
      end if;

      select gs::smallint
        into v_free_slot
        from generate_series(0, 49) gs
       where not exists (
         select 1
           from public.character_items ci
          where ci.character_id = v_char.id
            and ci.equipped = false
            and ci.bag_slot = gs::smallint
            and not (ci.bag_slot = any(v_freed_slots))
       )
       order by gs asc
       limit 1;

      if v_free_slot is null then
        return jsonb_build_object('ok', false, 'code', 'INVENTORY_FULL', 'error', '소모품·재료 가방 슬롯(50칸)이 가득 찼습니다.');
      end if;
    end if;
  else
    if (v_total_rows - v_freed_rows + 1) > v_max_total_rows then
      return jsonb_build_object('ok', false, 'code', 'INVENTORY_FULL', 'error', '가방 여유 공간이 부족합니다.');
    end if;

    select gs::smallint
      into v_free_slot
      from generate_series(50, 99) gs
     where not exists (
       select 1
         from public.character_items ci
        where ci.character_id = v_char.id
          and ci.equipped = false
          and ci.bag_slot = gs::smallint
     )
     order by gs asc
     limit 1;

    if v_free_slot is null then
      return jsonb_build_object('ok', false, 'code', 'INVENTORY_FULL', 'error', '장비 가방 슬롯(50칸)이 가득 찼습니다.');
    end if;
  end if;

  v_new_cur := v_char.cur - v_total_cost;
  update public.characters
     set cur = v_new_cur,
         updated_at = v_now
   where id = v_char.id;

  for v_mat in select jsonb_array_elements(v_materials)
  loop
    v_mat_id := v_mat->>'item_id';
    v_remain_deduct := ((v_mat->>'qty')::int) * p_qty;

    for v_ci in
      select ci.id, ci.qty
        from public.character_items ci
       where ci.character_id = v_char.id
         and ci.equipped = false
         and coalesce(ci.bag_slot, 0) < 100
         and ci.item_id = v_mat_id
       order by ci.bag_slot asc nulls last, ci.id asc
    loop
      exit when v_remain_deduct <= 0;
      if v_ci.qty <= v_remain_deduct then
        delete from public.character_items where id = v_ci.id;
        v_remain_deduct := v_remain_deduct - v_ci.qty;
      else
        update public.character_items
           set qty = v_ci.qty - v_remain_deduct
         where id = v_ci.id;
        v_remain_deduct := 0;
      end if;
    end loop;

    if v_remain_deduct > 0 then
      raise exception 'CRAFT_MATERIAL_UNDERFLOW:%', v_mat_id;
    end if;
  end loop;

  if v_stackable then
    if v_has_existing_out then
      update public.character_items
         set qty = qty + v_output_qty
       where id = v_existing_out.id
       returning id into v_granted_row_id;
    else
      insert into public.character_items (
        character_id, item_id, enhance, qty, bag_slot, equip_slot, equipped, durability, bound, affix_id
      )
      values (
        v_char.id, v_result_item_id, 0, v_output_qty, v_free_slot, null, false, 100, false, null
      )
      returning id into v_granted_row_id;
    end if;
  else
    insert into public.character_items (
      character_id, item_id, enhance, qty, bag_slot, equip_slot, equipped, durability, bound, affix_id
    )
    values (
      v_char.id, v_result_item_id, 0, 1, v_free_slot, v_equip_slot, false, 100, false, null
    )
    returning id into v_granted_row_id;
  end if;

  insert into public.audit_log (rpc_name, actor_character_id, payload, ok)
  values (
    'api_craft_item',
    v_char.id,
    jsonb_build_object(
      'recipe_id', v_recipe_id,
      'qty', p_qty,
      'result_item_id', v_result_item_id,
      'result_qty', v_output_qty,
      'stackable', v_stackable,
      'total_cost', v_total_cost,
      'before_cur', v_char.cur,
      'after_cur', v_new_cur,
      'materials', v_materials,
      'granted_row_id', v_granted_row_id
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
    'recipe_id', v_recipe_id,
    'qty', p_qty,
    'result_item_id', v_result_item_id,
    'result_qty', v_output_qty,
    'stackable', v_stackable,
    'total_cost', v_total_cost,
    'before_cur', v_char.cur,
    'cur', v_new_cur,
    'granted_row_id', v_granted_row_id,
    'items', v_items,
    'warehouse', v_warehouse
  );
end;
$$;

-- ----------------------------------------------------------------------------
-- 3) api_shop_buy: 총 아이템 수용 상한 150 -> 220 통일 및 소모품 병합 시 affix_id null 보호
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
  v_is_sanctuary_holder boolean := false;
  v_item_id text := trim(coalesce(p_item_id, ''));
  v_base_unit_price bigint;
  v_price_bps integer := 10000;
  v_surcharge_bps integer := 10000;
  v_surcharge_pct integer := 0;
  v_discount_bps integer := 10000;
  v_discount_pct integer := 0;
  v_unit_price bigint;
  v_stackable boolean;
  v_equip_slot text;
  v_max_bulk_qty integer := 999;
  v_max_stack integer := 9999;
  v_max_total_rows integer := 220;
  v_base_total_cost bigint;
  v_total_cost bigint;
  v_surcharge_burned bigint := 0;
  v_discount_saved bigint := 0;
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

  if p_qty is null or p_qty < 1 then
    return jsonb_build_object(
      'ok', false,
      'code', 'INVALID_QTY',
      'error', 'Quantity must be an integer >= 1'
    );
  end if;

  select sc.unit_price, sc.stackable, sc.equip_slot
    into v_base_unit_price, v_stackable, v_equip_slot
    from (
      values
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
        ('soul_bond_stone',       320::bigint,   true,  null::text),
        ('swift_elixir',          180::bigint,   true,  null::text),
        ('valor_draught',         340::bigint,   true,  null::text),
        ('gale_essence',          340::bigint,   true,  null::text),
        ('arcane_focus_tonic',    340::bigint,   true,  null::text),
        ('form_imprint_scroll',   420::bigint,   true,  null::text),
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
        ('ar_cloak_1',            500::bigint,   false, 'cloak'::text),
        ('cloak_ward',            3400::bigint,  false, 'cloak'::text)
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

  if v_align_grade = 'deep_chaos' then
    v_price_bps := 13500;
    v_surcharge_bps := 13500;
    v_surcharge_pct := 35;
  elsif v_align_grade = 'chaos' then
    v_price_bps := 12000;
    v_surcharge_bps := 12000;
    v_surcharge_pct := 20;
  elsif v_is_sanctuary_holder then
    v_price_bps := 9500;
    v_discount_bps := 9500;
    v_discount_pct := 5;
  else
    v_price_bps := 10000;
  end if;

  if v_price_bps = 10000 then
    v_unit_price := v_base_unit_price;
  else
    v_unit_price := greatest(
      1::bigint,
      (v_base_unit_price * v_price_bps::bigint + 5000::bigint) / 10000::bigint
    );
  end if;

  perform 1
    from public.character_items ci
   where ci.character_id = v_char.id
   for update;

  v_base_total_cost := v_base_unit_price * p_qty::bigint;
  v_total_cost := v_unit_price * p_qty::bigint;
  v_surcharge_burned := greatest(0::bigint, v_total_cost - v_base_total_cost);
  v_discount_saved := greatest(0::bigint, v_base_total_cost - v_total_cost);

  if v_total_cost <= 0 or v_char.cur < v_total_cost then
    return jsonb_build_object(
      'ok', false,
      'code', 'INSUFFICIENT_CUR',
      'cur', v_char.cur,
      'required_cur', v_total_cost,
      'base_unit_price', v_base_unit_price,
      'unit_price', v_unit_price,
      'surcharge_pct', v_surcharge_pct,
      'discount_pct', v_discount_pct,
      'is_sanctuary_holder', v_is_sanctuary_holder,
      'alignment_grade', v_align_grade,
      'qty', p_qty,
      'error', 'Insufficient currency for shop purchase'
    );
  end if;

  select count(*)::int
    into v_total_rows
    from public.character_items ci
   where ci.character_id = v_char.id;

  if v_stackable then
    select coalesce(sum(ci.qty), 0)::int
      into v_existing_item_qty
      from public.character_items ci
     where ci.character_id = v_char.id
       and ci.equipped = false
       and ci.equip_slot is null
       and ci.enhance = 0
       and ci.bound = false
       and ci.affix_id is null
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
        'error', 'Stack limit (9999) exceeded'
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
       and ci.affix_id is null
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

      delete from public.character_items ci
       where ci.character_id = v_char.id
         and ci.equipped = false
         and ci.equip_slot is null
         and ci.enhance = 0
         and ci.bound = false
         and ci.affix_id is null
         and coalesce(ci.bag_slot, 0) between 0 and 49
         and ci.item_id = v_item_id
         and ci.id <> v_existing_stack_id;

      if v_existing_item_qty + p_qty <> v_new_qty then
        update public.character_items
           set qty = v_existing_item_qty + p_qty
         where id = v_existing_stack_id
         returning qty into v_new_qty;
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
        bound,
        affix_id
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
        false,
        null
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
      bound,
      affix_id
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
      false,
      null
    )
    returning id, bag_slot, qty
      into v_item_row_id, v_assigned_slot, v_new_qty;
  end if;

  update public.characters
     set cur = cur - v_total_cost,
         updated_at = v_now
   where id = v_char.id
   returning cur
     into v_after_cur;

  insert into public.audit_log (rpc_name, actor_character_id, payload, ok)
  values (
    'api_shop_buy',
    v_char.id,
    jsonb_build_object(
      'item_id', v_item_id,
      'qty', p_qty,
      'base_unit_price', v_base_unit_price,
      'unit_price', v_unit_price,
      'price_bps', v_price_bps,
      'surcharge_bps', v_surcharge_bps,
      'surcharge_pct', v_surcharge_pct,
      'surcharge_burned', v_surcharge_burned,
      'discount_bps', v_discount_bps,
      'discount_pct', v_discount_pct,
      'discount_saved', v_discount_saved,
      'is_sanctuary_holder', v_is_sanctuary_holder,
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
    'price_bps', v_price_bps,
    'surcharge_bps', v_surcharge_bps,
    'surcharge_pct', v_surcharge_pct,
    'surcharge_burned', v_surcharge_burned,
    'discount_bps', v_discount_bps,
    'discount_pct', v_discount_pct,
    'discount_saved', v_discount_saved,
    'is_sanctuary_holder', v_is_sanctuary_holder,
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
-- 4) 결의단 공용 창고 RPC 3종: 입고·조회·출고 전 과정에서 affix_id 100% 보존
-- ----------------------------------------------------------------------------
create or replace function public.api_guild_warehouse_deposit(
  p_session_token text,
  p_cur bigint default 0,
  p_items jsonb default '[]'::jsonb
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
  v_guild public.guilds%rowtype;
  v_caller_char public.characters%rowtype;
  v_dep_cur bigint := coalesce(p_cur, 0);
  v_items_arg jsonb := coalesce(p_items, '[]'::jsonb);
  v_elem jsonb;
  v_req_row_id bigint;
  v_req_bag_slot smallint;
  v_req_item_id text;
  v_req_enhance int;
  v_req_has_affix_key boolean;
  v_req_affix_id text;
  v_req_qty int;
  v_ci public.character_items%rowtype;
  v_is_equip boolean;
  v_clean_affix text;
  v_used_row_ids bigint[] := array[]::bigint[];
  v_used_bag_slots smallint[] := array[]::smallint[];
  v_plan jsonb := '[]'::jsonb;
  v_entry jsonb;
  v_existing_wh_id uuid;
  v_inserted_wh_id uuid;
  v_deposited_items jsonb := '[]'::jsonb;
  v_new_char_cur bigint;
  v_new_wh_cur bigint;
  v_now timestamptz := now();
begin
  if v_token = '' then
    return jsonb_build_object('ok', false, 'code', 'INVALID_SESSION', 'error', 'INVALID_SESSION');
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
    return jsonb_build_object('ok', false, 'code', 'INVALID_SESSION', 'error', 'INVALID_SESSION');
  end if;
  select g.*
    into v_guild
    from public.guild_members gm
    join public.guilds g on g.id = gm.guild_id
   where gm.character_id = v_caller_id
     and gm.status = 'joined'
     and g.status = 'active'
     for update of g;
  if not found then
    return jsonb_build_object(
      'ok', false,
      'status_code', 403,
      'code', 'FORBIDDEN_NOT_GUILD_MEMBER',
      'error', 'FORBIDDEN_NOT_GUILD_MEMBER'
    );
  end if;
  if v_dep_cur < 0 or v_dep_cur > 999999999 then
    return jsonb_build_object('ok', false, 'code', 'INVALID_AMOUNT', 'error', 'INVALID_AMOUNT');
  end if;
  if jsonb_typeof(v_items_arg) <> 'array' or jsonb_array_length(v_items_arg) > 20 then
    return jsonb_build_object('ok', false, 'code', 'INVALID_ITEMS', 'error', 'INVALID_ITEMS');
  end if;
  if v_dep_cur = 0 and jsonb_array_length(v_items_arg) = 0 then
    return jsonb_build_object('ok', false, 'code', 'EMPTY_TRANSACTION', 'error', 'EMPTY_TRANSACTION');
  end if;
  perform 1
    from public.guild_warehouse_items gwi
   where gwi.guild_id = v_guild.id
   order by gwi.id asc
     for update;
  select *
    into v_caller_char
    from public.characters c
   where c.id = v_caller_id
     and c.deleted_at is null
     for update;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'INVALID_SESSION', 'error', 'INVALID_SESSION');
  end if;
  if v_caller_char.cur < v_dep_cur then
    return jsonb_build_object(
      'ok', false,
      'code', 'INSUFFICIENT_CURRENCY',
      'error', 'INSUFFICIENT_CURRENCY',
      'available_cur', v_caller_char.cur,
      'requested_cur', v_dep_cur
    );
  end if;
  perform 1
    from public.character_items ci
   where ci.character_id = v_caller_id
   order by ci.id asc
     for update;
  for v_elem in select jsonb_array_elements(v_items_arg)
  loop
    if jsonb_typeof(v_elem) <> 'object' then
      return jsonb_build_object('ok', false, 'code', 'INVALID_ITEMS', 'error', 'INVALID_ITEMS');
    end if;
    v_req_row_id := null;
    if v_elem ? 'character_item_id' and jsonb_typeof(v_elem->'character_item_id') in ('number', 'string') and (v_elem->>'character_item_id') ~ '^\d+$' then
      v_req_row_id := (v_elem->>'character_item_id')::bigint;
    elsif v_elem ? 'item_row_id' and jsonb_typeof(v_elem->'item_row_id') in ('number', 'string') and (v_elem->>'item_row_id') ~ '^\d+$' then
      v_req_row_id := (v_elem->>'item_row_id')::bigint;
    elsif v_elem ? 'id' and jsonb_typeof(v_elem->'id') in ('number', 'string') and (v_elem->>'id') ~ '^\d+$' then
      v_req_row_id := (v_elem->>'id')::bigint;
    end if;
    v_req_bag_slot := null;
    if v_elem ? 'bag_slot' and jsonb_typeof(v_elem->'bag_slot') in ('number', 'string') and (v_elem->>'bag_slot') ~ '^-?\d+$' then
      v_req_bag_slot := (v_elem->>'bag_slot')::smallint;
    end if;
    v_req_item_id := nullif(trim(coalesce(v_elem->>'item_id', '')), '');
    if v_req_item_id = 'bound_abyss_crystal' then
      return jsonb_build_object('ok', false, 'code', 'ITEM_BOUND', 'error', 'ITEM_BOUND', 'item_id', v_req_item_id);
    end if;
    v_req_enhance := null;
    if v_elem ? 'enhance' and jsonb_typeof(v_elem->'enhance') = 'number' then
      v_req_enhance := (v_elem->>'enhance')::int;
    elsif v_elem ? 'enchant' and jsonb_typeof(v_elem->'enchant') = 'number' then
      v_req_enhance := (v_elem->>'enchant')::int;
    end if;
    v_req_has_affix_key := (v_elem ? 'affix_id');
    v_req_affix_id := nullif(lower(trim(coalesce(v_elem->>'affix_id', ''))), '');
    v_req_qty := coalesce((v_elem->>'qty')::int, 1);
    if v_req_qty <= 0 or v_req_qty > 9999 then
      return jsonb_build_object('ok', false, 'code', 'INVALID_ITEM_QTY', 'error', 'INVALID_ITEM_QTY');
    end if;
    if v_req_row_id is not null then
      select *
        into v_ci
        from public.character_items ci
       where ci.id = v_req_row_id
         and ci.character_id = v_caller_id;
      if not found then
        return jsonb_build_object('ok', false, 'code', 'ITEM_NOT_OWNED', 'error', 'ITEM_NOT_OWNED');
      end if;
      if v_ci.equipped = true then
        return jsonb_build_object('ok', false, 'code', 'ITEM_EQUIPPED', 'error', 'ITEM_EQUIPPED', 'item_id', v_ci.item_id);
      end if;
    elsif v_req_bag_slot is not null then
      select *
        into v_ci
        from public.character_items ci
       where ci.character_id = v_caller_id
         and ci.equipped = false
         and ci.bag_slot = v_req_bag_slot
       order by ci.id asc
       limit 1;
      if not found then
        return jsonb_build_object('ok', false, 'code', 'ITEM_NOT_OWNED', 'error', 'ITEM_NOT_OWNED');
      end if;
    elsif v_req_item_id is not null then
      select *
        into v_ci
        from public.character_items ci
       where ci.character_id = v_caller_id
         and ci.equipped = false
         and coalesce(ci.bag_slot, 0) < 100
         and ci.item_id = v_req_item_id
         and (v_req_enhance is null or ci.enhance = v_req_enhance)
         and (not v_req_has_affix_key or ci.affix_id is not distinct from v_req_affix_id)
         and not (ci.id = any(v_used_row_ids))
       order by ci.bag_slot asc nulls last, ci.id asc
       limit 1;
      if not found then
        if exists (
          select 1
            from public.character_items eci
           where eci.character_id = v_caller_id
             and eci.equipped = true
             and eci.item_id = v_req_item_id
             and (v_req_enhance is null or eci.enhance = v_req_enhance)
        ) then
          return jsonb_build_object('ok', false, 'code', 'ITEM_EQUIPPED', 'error', 'ITEM_EQUIPPED', 'item_id', v_req_item_id);
        end if;
        return jsonb_build_object('ok', false, 'code', 'ITEM_NOT_OWNED', 'error', 'ITEM_NOT_OWNED', 'item_id', v_req_item_id);
      end if;
    else
      return jsonb_build_object('ok', false, 'code', 'INVALID_ITEMS', 'error', 'INVALID_ITEMS');
    end if;
    if coalesce(v_ci.bag_slot, 0) >= 100 then
      return jsonb_build_object('ok', false, 'code', 'ITEM_IN_WAREHOUSE', 'error', 'ITEM_IN_WAREHOUSE');
    end if;
    if v_ci.bound = true or v_ci.item_id = 'bound_abyss_crystal' then
      return jsonb_build_object('ok', false, 'code', 'ITEM_BOUND', 'error', 'ITEM_BOUND', 'item_id', v_ci.item_id);
    end if;
    if v_req_item_id is not null and v_ci.item_id <> v_req_item_id then
      return jsonb_build_object('ok', false, 'code', 'ITEM_MISMATCH', 'error', 'ITEM_MISMATCH');
    end if;
    if v_req_enhance is not null and v_ci.enhance <> v_req_enhance then
      return jsonb_build_object('ok', false, 'code', 'ITEM_MISMATCH', 'error', 'ITEM_MISMATCH');
    end if;
    if v_ci.qty < v_req_qty then
      return jsonb_build_object(
        'ok', false,
        'code', 'INSUFFICIENT_ITEM_QTY',
        'error', 'INSUFFICIENT_ITEM_QTY',
        'available_qty', v_ci.qty,
        'requested_qty', v_req_qty
      );
    end if;
    if v_ci.id = any(v_used_row_ids) or (v_ci.bag_slot is not null and v_ci.bag_slot = any(v_used_bag_slots)) then
      return jsonb_build_object('ok', false, 'code', 'DUPLICATE_DEPOSIT_ITEM', 'error', 'DUPLICATE_DEPOSIT_ITEM');
    end if;
    v_used_row_ids := array_append(v_used_row_ids, v_ci.id);
    if v_ci.bag_slot is not null then
      v_used_bag_slots := array_append(v_used_bag_slots, v_ci.bag_slot);
    end if;
    v_is_equip := (
      v_ci.equip_slot is not null
      or v_ci.enhance > 0
      or v_ci.affix_id is not null
      or coalesce(v_ci.bag_slot, 0) between 50 and 99
    );
    v_plan := v_plan || jsonb_build_array(
      jsonb_build_object(
        'src_row_id', v_ci.id,
        'src_qty', v_ci.qty,
        'item_id', v_ci.item_id,
        'enhance', v_ci.enhance,
        'qty', v_req_qty,
        'equip_slot', v_ci.equip_slot,
        'durability', v_ci.durability,
        'affix_id', v_ci.affix_id,
        'is_equipment', v_is_equip
      )
    );
  end loop;
  v_new_char_cur := v_caller_char.cur - v_dep_cur;
  v_new_wh_cur := greatest(0, coalesce(v_guild.warehouse_cur, v_guild.vault_cur, 0)) + v_dep_cur;
  if v_dep_cur > 0 then
    update public.characters
       set cur = v_new_char_cur,
           updated_at = v_now
     where id = v_caller_id;
    update public.guilds
       set warehouse_cur = v_new_wh_cur,
           vault_cur = v_new_wh_cur,
           updated_at = v_now
     where id = v_guild.id;
  end if;
  for v_entry in select jsonb_array_elements(v_plan)
  loop
    v_clean_affix := nullif(lower(trim(coalesce(v_entry->>'affix_id', ''))), '');
    if v_clean_affix is not null and v_clean_affix not in (
         'keen', 'fierce', 'sturdy', 'vital', 'arcane', 'vampiric', 'avarice', 'warding'
       ) then
      v_clean_affix := null;
    end if;

    if (v_entry->>'src_qty')::int = (v_entry->>'qty')::int then
      delete from public.character_items
       where id = (v_entry->>'src_row_id')::bigint
         and character_id = v_caller_id;
    else
      update public.character_items
         set qty = qty - (v_entry->>'qty')::int
       where id = (v_entry->>'src_row_id')::bigint
         and character_id = v_caller_id;
    end if;
    if (v_entry->>'is_equipment')::boolean then
      insert into public.guild_warehouse_items (
        guild_id,
        item_id,
        qty,
        enhance,
        equip_slot,
        durability,
        bound,
        affix_id,
        deposited_by,
        meta,
        created_at,
        updated_at
      )
      values (
        v_guild.id,
        v_entry->>'item_id',
        (v_entry->>'qty')::int,
        (v_entry->>'enhance')::int,
        nullif(v_entry->>'equip_slot', ''),
        (v_entry->>'durability')::smallint,
        false,
        v_clean_affix,
        v_caller_id,
        jsonb_build_object(
          'is_equipment', true,
          'equip_slot', nullif(v_entry->>'equip_slot', ''),
          'affix_id', v_clean_affix
        ),
        v_now,
        v_now
      )
      returning id into v_inserted_wh_id;
    else
      select gwi.id
        into v_existing_wh_id
        from public.guild_warehouse_items gwi
       where gwi.guild_id = v_guild.id
         and gwi.item_id = (v_entry->>'item_id')
         and gwi.enhance = 0
         and gwi.equip_slot is null
         and gwi.affix_id is null
         and not coalesce((gwi.meta->>'is_equipment')::boolean, false)
       order by gwi.created_at asc, gwi.id asc
       limit 1;
      if v_existing_wh_id is not null then
        update public.guild_warehouse_items
           set qty = qty + (v_entry->>'qty')::int,
               deposited_by = v_caller_id,
               updated_at = v_now
         where id = v_existing_wh_id
         returning id into v_inserted_wh_id;
      else
        insert into public.guild_warehouse_items (
          guild_id,
          item_id,
          qty,
          enhance,
          equip_slot,
          durability,
          bound,
          affix_id,
          deposited_by,
          meta,
          created_at,
          updated_at
        )
        values (
          v_guild.id,
          v_entry->>'item_id',
          (v_entry->>'qty')::int,
          0,
          null,
          (v_entry->>'durability')::smallint,
          false,
          null,
          v_caller_id,
          jsonb_build_object('is_equipment', false),
          v_now,
          v_now
        )
        returning id into v_inserted_wh_id;
      end if;
    end if;
    v_deposited_items := v_deposited_items || jsonb_build_array(
      jsonb_build_object(
        'warehouse_item_id', v_inserted_wh_id,
        'item_id', v_entry->>'item_id',
        'qty', (v_entry->>'qty')::int,
        'enhance', (v_entry->>'enhance')::int,
        'affix_id', v_clean_affix
      )
    );
  end loop;
  insert into public.audit_log (rpc_name, actor_character_id, payload, ok)
  values (
    'api_guild_warehouse_deposit',
    v_caller_id,
    jsonb_build_object(
      'guild_id', v_guild.id,
      'deposited_cur', v_dep_cur,
      'warehouse_cur_after', v_new_wh_cur,
      'deposited_items', v_deposited_items
    ),
    true
  );
  return jsonb_build_object(
    'ok', true,
    'guild_id', v_guild.id,
    'deposited_cur', v_dep_cur,
    'character_cur_after', v_new_char_cur,
    'warehouse_cur', v_new_wh_cur,
    'deposited_items', v_deposited_items
  );
end;
$$;

create or replace function public.api_guild_warehouse_list(
  p_session_token text,
  p_guild_id uuid default null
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
  v_membership record;
  v_items_json jsonb := '[]'::jsonb;
begin
  if v_token = '' then
    return jsonb_build_object('ok', false, 'code', 'INVALID_SESSION', 'error', 'INVALID_SESSION');
  end if;

  v_token_hash := encode(extensions.digest(convert_to(v_token, 'UTF8'), 'sha256'), 'hex');

  select s.character_id
    into v_caller_id
    from public.sessions s
    join public.characters c on c.id = s.character_id
   where s.token_hash = v_token_hash
     and s.expires_at > now()
     and c.deleted_at is null
   limit 1;

  if v_caller_id is null then
    return jsonb_build_object('ok', false, 'code', 'INVALID_SESSION', 'error', 'INVALID_SESSION');
  end if;

  select g.id as guild_id,
         g.name as guild_name,
         greatest(0, coalesce(g.warehouse_cur, g.vault_cur, 0)) as wh_cur,
         gm.role as my_role
    into v_membership
    from public.guild_members gm
    join public.guilds g on g.id = gm.guild_id
   where gm.character_id = v_caller_id
     and gm.status = 'joined'
     and g.status = 'active'
     and (p_guild_id is null or g.id = p_guild_id)
   limit 1;

  if not found then
    return jsonb_build_object(
      'ok', false,
      'status_code', 403,
      'code', 'FORBIDDEN_NOT_GUILD_MEMBER',
      'error', 'FORBIDDEN_NOT_GUILD_MEMBER'
    );
  end if;

  select coalesce(
           jsonb_agg(
             jsonb_build_object(
               'id', gwi.id,
               'item_id', gwi.item_id,
               'qty', gwi.qty,
               'enhance', gwi.enhance,
               'enchant', gwi.enhance,
               'equip_slot', gwi.equip_slot,
               'durability', gwi.durability,
               'affix_id', coalesce(gwi.affix_id, nullif(gwi.meta->>'affix_id', '')),
               'deposited_by', gwi.deposited_by,
               'deposited_by_name', coalesce(dc.name, ''),
               'created_at', gwi.created_at,
               'updated_at', gwi.updated_at
             )
             order by gwi.created_at asc, gwi.id asc
           ),
           '[]'::jsonb
         )
    into v_items_json
    from public.guild_warehouse_items gwi
    left join public.characters dc on dc.id = gwi.deposited_by
   where gwi.guild_id = v_membership.guild_id
     and gwi.qty > 0;

  return jsonb_build_object(
    'ok', true,
    'guild_id', v_membership.guild_id,
    'my_role', v_membership.my_role,
    'warehouse_cur', v_membership.wh_cur,
    'items', v_items_json
  );
end;
$$;

create or replace function public.api_guild_warehouse_withdraw(
  p_session_token text,
  p_cur bigint default 0,
  p_items jsonb default '[]'::jsonb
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
  v_guild public.guilds%rowtype;
  v_my_role text;
  v_caller_char public.characters%rowtype;
  v_wd_cur bigint := coalesce(p_cur, 0);
  v_items_arg jsonb := coalesce(p_items, '[]'::jsonb);
  v_cur_wh bigint := 0;
  v_elem jsonb;
  v_req_wh_id uuid;
  v_raw_id_str text;
  v_req_item_id text;
  v_req_enhance int;
  v_req_qty int;
  v_gwi public.guild_warehouse_items%rowtype;
  v_gwi_affix text;
  v_clean_affix text;
  v_used_wh_ids uuid[] := array[]::uuid[];
  v_plan jsonb := '[]'::jsonb;
  v_entry jsonb;
  v_is_equip boolean;
  v_next_slot smallint;
  v_existing_stack_id bigint;
  v_withdrawn_items jsonb := '[]'::jsonb;
  v_new_wh_cur bigint;
  v_new_char_cur bigint;
  v_now timestamptz := now();
begin
  if v_token = '' then
    return jsonb_build_object('ok', false, 'code', 'INVALID_SESSION', 'error', 'INVALID_SESSION');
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
    return jsonb_build_object('ok', false, 'code', 'INVALID_SESSION', 'error', 'INVALID_SESSION');
  end if;

  select g.*
    into v_guild
    from public.guild_members gm
    join public.guilds g on g.id = gm.guild_id
   where gm.character_id = v_caller_id
     and gm.status = 'joined'
     and g.status = 'active'
     for update of g;

  if not found then
    return jsonb_build_object(
      'ok', false,
      'status_code', 403,
      'code', 'FORBIDDEN_NOT_GUILD_MEMBER',
      'error', 'FORBIDDEN_NOT_GUILD_MEMBER'
    );
  end if;

  select gm.role
    into v_my_role
    from public.guild_members gm
   where gm.guild_id = v_guild.id
     and gm.character_id = v_caller_id
     and gm.status = 'joined'
     for update;

  if v_my_role not in ('leader', 'officer') then
    return jsonb_build_object(
      'ok', false,
      'status_code', 403,
      'code', 'FORBIDDEN_WAREHOUSE_ROLE',
      'error', 'FORBIDDEN_WAREHOUSE_ROLE'
    );
  end if;

  if v_wd_cur < 0 or v_wd_cur > 999999999 then
    return jsonb_build_object('ok', false, 'code', 'INVALID_AMOUNT', 'error', 'INVALID_AMOUNT');
  end if;

  if jsonb_typeof(v_items_arg) <> 'array' or jsonb_array_length(v_items_arg) > 20 then
    return jsonb_build_object('ok', false, 'code', 'INVALID_ITEMS', 'error', 'INVALID_ITEMS');
  end if;

  if v_wd_cur = 0 and jsonb_array_length(v_items_arg) = 0 then
    return jsonb_build_object('ok', false, 'code', 'EMPTY_TRANSACTION', 'error', 'EMPTY_TRANSACTION');
  end if;

  v_cur_wh := greatest(0, coalesce(v_guild.warehouse_cur, v_guild.vault_cur, 0));
  if v_cur_wh < v_wd_cur then
    return jsonb_build_object(
      'ok', false,
      'code', 'INSUFFICIENT_WAREHOUSE_CURRENCY',
      'error', 'INSUFFICIENT_WAREHOUSE_CURRENCY',
      'available_cur', v_cur_wh,
      'requested_cur', v_wd_cur
    );
  end if;

  perform 1
    from public.guild_warehouse_items gwi
   where gwi.guild_id = v_guild.id
   order by gwi.id asc
     for update;

  for v_elem in select jsonb_array_elements(v_items_arg)
  loop
    if jsonb_typeof(v_elem) <> 'object' then
      return jsonb_build_object('ok', false, 'code', 'INVALID_ITEMS', 'error', 'INVALID_ITEMS');
    end if;

    v_req_wh_id := null;
    v_raw_id_str := nullif(trim(coalesce(v_elem->>'warehouse_item_id', v_elem->>'id', '')), '');
    if v_raw_id_str is not null and v_raw_id_str ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
      v_req_wh_id := v_raw_id_str::uuid;
    elsif v_raw_id_str is not null then
      return jsonb_build_object('ok', false, 'code', 'INSUFFICIENT_WAREHOUSE_ITEM', 'error', 'INSUFFICIENT_WAREHOUSE_ITEM');
    end if;

    v_req_item_id := nullif(trim(coalesce(v_elem->>'item_id', '')), '');

    v_req_enhance := null;
    if v_elem ? 'enhance' and jsonb_typeof(v_elem->'enhance') = 'number' then
      v_req_enhance := (v_elem->>'enhance')::int;
    elsif v_elem ? 'enchant' and jsonb_typeof(v_elem->'enchant') = 'number' then
      v_req_enhance := (v_elem->>'enchant')::int;
    end if;

    v_req_qty := coalesce((v_elem->>'qty')::int, 1);
    if v_req_qty <= 0 or v_req_qty > 9999 then
      return jsonb_build_object('ok', false, 'code', 'INVALID_ITEM_QTY', 'error', 'INVALID_ITEM_QTY');
    end if;

    if v_req_wh_id is not null then
      select *
        into v_gwi
        from public.guild_warehouse_items gwi
       where gwi.id = v_req_wh_id
         and gwi.guild_id = v_guild.id;

      if not found then
        return jsonb_build_object('ok', false, 'code', 'INSUFFICIENT_WAREHOUSE_ITEM', 'error', 'INSUFFICIENT_WAREHOUSE_ITEM');
      end if;
    elsif v_req_item_id is not null then
      select *
        into v_gwi
        from public.guild_warehouse_items gwi
       where gwi.guild_id = v_guild.id
         and gwi.item_id = v_req_item_id
         and (v_req_enhance is null or gwi.enhance = v_req_enhance)
         and gwi.qty > 0
         and not (gwi.id = any(v_used_wh_ids))
       order by gwi.created_at asc, gwi.id asc
       limit 1;

      if not found then
        return jsonb_build_object('ok', false, 'code', 'INSUFFICIENT_WAREHOUSE_ITEM', 'error', 'INSUFFICIENT_WAREHOUSE_ITEM');
      end if;
    else
      return jsonb_build_object('ok', false, 'code', 'INVALID_ITEMS', 'error', 'INVALID_ITEMS');
    end if;

    if v_req_item_id is not null and v_gwi.item_id <> v_req_item_id then
      return jsonb_build_object('ok', false, 'code', 'INSUFFICIENT_WAREHOUSE_ITEM', 'error', 'INSUFFICIENT_WAREHOUSE_ITEM');
    end if;

    if v_req_enhance is not null and v_gwi.enhance <> v_req_enhance then
      return jsonb_build_object('ok', false, 'code', 'INSUFFICIENT_WAREHOUSE_ITEM', 'error', 'INSUFFICIENT_WAREHOUSE_ITEM');
    end if;

    if v_gwi.qty < v_req_qty then
      return jsonb_build_object(
        'ok', false,
        'code', 'INSUFFICIENT_WAREHOUSE_ITEM',
        'error', 'INSUFFICIENT_WAREHOUSE_ITEM',
        'available_qty', v_gwi.qty,
        'requested_qty', v_req_qty
      );
    end if;

    if v_gwi.id = any(v_used_wh_ids) then
      return jsonb_build_object('ok', false, 'code', 'DUPLICATE_WITHDRAW_ITEM', 'error', 'DUPLICATE_WITHDRAW_ITEM');
    end if;

    v_used_wh_ids := array_append(v_used_wh_ids, v_gwi.id);
    v_gwi_affix := coalesce(v_gwi.affix_id, nullif(v_gwi.meta->>'affix_id', ''));

    v_is_equip := (
      v_gwi.equip_slot is not null
      or v_gwi.enhance > 0
      or v_gwi_affix is not null
      or coalesce((v_gwi.meta->>'is_equipment')::boolean, false)
    );

    v_plan := v_plan || jsonb_build_array(
      jsonb_build_object(
        'wh_id', v_gwi.id,
        'wh_qty', v_gwi.qty,
        'item_id', v_gwi.item_id,
        'enhance', v_gwi.enhance,
        'qty', v_req_qty,
        'equip_slot', v_gwi.equip_slot,
        'durability', v_gwi.durability,
        'affix_id', v_gwi_affix,
        'is_equipment', v_is_equip
      )
    );
  end loop;

  select *
    into v_caller_char
    from public.characters c
   where c.id = v_caller_id
     and c.deleted_at is null
     for update;

  if not found then
    return jsonb_build_object('ok', false, 'code', 'INVALID_SESSION', 'error', 'INVALID_SESSION');
  end if;

  perform 1
    from public.character_items ci
   where ci.character_id = v_caller_id
   order by ci.id asc
     for update;

  begin
    v_new_wh_cur := v_cur_wh - v_wd_cur;
    v_new_char_cur := v_caller_char.cur + v_wd_cur;

    if v_wd_cur > 0 then
      update public.guilds
         set warehouse_cur = v_new_wh_cur,
             vault_cur = v_new_wh_cur,
             updated_at = v_now
       where id = v_guild.id;

      update public.characters
         set cur = v_new_char_cur,
             updated_at = v_now
       where id = v_caller_id;
    end if;

    for v_entry in select jsonb_array_elements(v_plan)
    loop
      v_clean_affix := nullif(lower(trim(coalesce(v_entry->>'affix_id', ''))), '');
      if v_clean_affix is not null and v_clean_affix not in (
           'keen', 'fierce', 'sturdy', 'vital', 'arcane', 'vampiric', 'avarice', 'warding'
         ) then
        v_clean_affix := null;
      end if;

      if (v_entry->>'wh_qty')::int = (v_entry->>'qty')::int then
        delete from public.guild_warehouse_items
         where id = (v_entry->>'wh_id')::uuid
           and guild_id = v_guild.id;
      else
        update public.guild_warehouse_items
           set qty = qty - (v_entry->>'qty')::int,
               updated_at = v_now
         where id = (v_entry->>'wh_id')::uuid
           and guild_id = v_guild.id;
      end if;

      if (v_entry->>'is_equipment')::boolean then
        select s::smallint
          into v_next_slot
          from generate_series(50, 99) as s
         where not exists (
                 select 1
                   from public.character_items rci
                  where rci.character_id = v_caller_id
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
          v_caller_id,
          v_entry->>'item_id',
          (v_entry->>'enhance')::smallint,
          (v_entry->>'qty')::int,
          v_next_slot,
          nullif(v_entry->>'equip_slot', ''),
          false,
          (v_entry->>'durability')::smallint,
          false,
          v_clean_affix
        );
      else
        select rci.id
          into v_existing_stack_id
          from public.character_items rci
         where rci.character_id = v_caller_id
           and rci.equipped = false
           and rci.equip_slot is null
           and rci.enhance = 0
           and rci.bound = false
           and rci.affix_id is null
           and coalesce(rci.bag_slot, 0) between 0 and 49
           and rci.item_id = (v_entry->>'item_id')
         order by rci.bag_slot asc nulls last, rci.id asc
         limit 1;

        if v_existing_stack_id is not null then
          update public.character_items
             set qty = qty + (v_entry->>'qty')::int
           where id = v_existing_stack_id;
        else
          select s::smallint
            into v_next_slot
            from generate_series(0, 49) as s
           where not exists (
                   select 1
                     from public.character_items rci
                    where rci.character_id = v_caller_id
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
            v_caller_id,
            v_entry->>'item_id',
            0,
            (v_entry->>'qty')::int,
            v_next_slot,
            null,
            false,
            (v_entry->>'durability')::smallint,
            false,
            null
          );
        end if;
      end if;

      v_withdrawn_items := v_withdrawn_items || jsonb_build_array(
        jsonb_build_object(
          'warehouse_item_id', (v_entry->>'wh_id')::uuid,
          'item_id', v_entry->>'item_id',
          'qty', (v_entry->>'qty')::int,
          'enhance', (v_entry->>'enhance')::int,
          'affix_id', v_clean_affix
        )
      );
    end loop;

    insert into public.audit_log (rpc_name, actor_character_id, payload, ok)
    values (
      'api_guild_warehouse_withdraw',
      v_caller_id,
      jsonb_build_object(
        'guild_id', v_guild.id,
        'role', v_my_role,
        'withdrawn_cur', v_wd_cur,
        'warehouse_cur_after', v_new_wh_cur,
        'withdrawn_items', v_withdrawn_items
      ),
      true
    );
  exception
    when sqlstate 'P0001' then
      return jsonb_build_object(
        'ok', false,
        'code', 'RECEIVER_BAG_FULL',
        'error', 'RECEIVER_BAG_FULL'
      );
  end;

  return jsonb_build_object(
    'ok', true,
    'guild_id', v_guild.id,
    'withdrawn_cur', v_wd_cur,
    'character_cur_after', v_new_char_cur,
    'warehouse_cur', v_new_wh_cur,
    'withdrawn_items', v_withdrawn_items
  );
end;
$$;

-- ----------------------------------------------------------------------------
-- 5) 에스크로 우편 RPC 4종: 발송·목록·열람·수령 전 과정에서 affix_id 100% 보존
-- ----------------------------------------------------------------------------
create or replace function public.api_mail_send(
  p_session_token text,
  p_recipient_character_id uuid default null,
  p_recipient_name text default null,
  p_title text default '',
  p_body text default '',
  p_cur bigint default 0,
  p_items jsonb default '[]'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_token text := trim(coalesce(p_session_token, ''));
  v_token_hash text;
  v_sender record;
  v_sender_char public.characters%rowtype;
  v_recipient record;
  v_clean_recip_name text := nullif(trim(coalesce(p_recipient_name, '')), '');
  v_clean_title text := trim(coalesce(p_title, ''));
  v_clean_body text := coalesce(p_body, '');
  v_attach_cur bigint := coalesce(p_cur, 0);
  v_items_arg jsonb := coalesce(p_items, '[]'::jsonb);
  v_elem jsonb;
  v_req_row_id bigint;
  v_req_bag_slot smallint;
  v_req_item_id text;
  v_req_enhance int;
  v_req_has_affix_key boolean;
  v_req_affix_id text;
  v_req_qty int;
  v_ci public.character_items%rowtype;
  v_is_equip boolean;
  v_clean_affix text;
  v_used_row_ids bigint[] := array[]::bigint[];
  v_used_bag_slots smallint[] := array[]::smallint[];
  v_escrow_items jsonb := '[]'::jsonb;
  v_entry jsonb;
  v_mail_id uuid;
  v_new_sender_cur bigint;
  v_now timestamptz := now();
begin
  if v_token = '' then
    return jsonb_build_object('ok', false, 'code', 'INVALID_SESSION', 'error', 'INVALID_SESSION');
  end if;
  if char_length(v_clean_title) < 1 or char_length(v_clean_title) > 80 then
    return jsonb_build_object('ok', false, 'code', 'INVALID_TITLE', 'error', 'INVALID_TITLE');
  end if;
  if char_length(v_clean_body) > 500 then
    return jsonb_build_object('ok', false, 'code', 'INVALID_BODY', 'error', 'INVALID_BODY');
  end if;
  if v_attach_cur < 0 or v_attach_cur > 999999999 then
    return jsonb_build_object('ok', false, 'code', 'INVALID_AMOUNT', 'error', 'INVALID_AMOUNT');
  end if;
  if jsonb_typeof(v_items_arg) <> 'array' then
    return jsonb_build_object('ok', false, 'code', 'INVALID_ITEMS', 'error', 'INVALID_ITEMS');
  end if;
  if jsonb_array_length(v_items_arg) > 5 then
    return jsonb_build_object('ok', false, 'code', 'TOO_MANY_ATTACHMENTS', 'error', 'TOO_MANY_ATTACHMENTS');
  end if;
  v_token_hash := encode(extensions.digest(convert_to(v_token, 'UTF8'), 'sha256'), 'hex');
  select c.id, c.room_code, c.name
    into v_sender
    from public.sessions s
    join public.characters c on c.id = s.character_id
   where s.token_hash = v_token_hash
     and s.expires_at > v_now
     and c.deleted_at is null
   limit 1;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'INVALID_SESSION', 'error', 'INVALID_SESSION');
  end if;
  if p_recipient_character_id is not null then
    if p_recipient_character_id = v_sender.id then
      return jsonb_build_object('ok', false, 'code', 'SELF_MAIL_NOT_ALLOWED', 'error', 'SELF_MAIL_NOT_ALLOWED');
    end if;
    select c.id, c.room_code, c.name
      into v_recipient
      from public.characters c
     where c.id = p_recipient_character_id
       and c.room_code = v_sender.room_code
       and c.deleted_at is null
     limit 1;
  elsif v_clean_recip_name is not null then
    if v_clean_recip_name = v_sender.name then
      return jsonb_build_object('ok', false, 'code', 'SELF_MAIL_NOT_ALLOWED', 'error', 'SELF_MAIL_NOT_ALLOWED');
    end if;
    select c.id, c.room_code, c.name
      into v_recipient
      from public.characters c
     where c.room_code = v_sender.room_code
       and c.name = v_clean_recip_name
       and c.deleted_at is null
     limit 1;
  else
    return jsonb_build_object('ok', false, 'code', 'RECIPIENT_NOT_FOUND', 'error', 'RECIPIENT_NOT_FOUND');
  end if;
  if v_recipient.id is null then
    return jsonb_build_object('ok', false, 'code', 'RECIPIENT_NOT_FOUND', 'error', 'RECIPIENT_NOT_FOUND');
  end if;
  if v_recipient.id = v_sender.id then
    return jsonb_build_object('ok', false, 'code', 'SELF_MAIL_NOT_ALLOWED', 'error', 'SELF_MAIL_NOT_ALLOWED');
  end if;
  select *
    into v_sender_char
    from public.characters c
   where c.id = v_sender.id
     and c.deleted_at is null
     for update;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'INVALID_SESSION', 'error', 'INVALID_SESSION');
  end if;
  if v_sender_char.cur < v_attach_cur then
    return jsonb_build_object(
      'ok', false,
      'code', 'INSUFFICIENT_CURRENCY',
      'error', 'INSUFFICIENT_CURRENCY',
      'available_cur', v_sender_char.cur,
      'requested_cur', v_attach_cur
    );
  end if;
  perform 1
    from public.character_items ci
   where ci.character_id = v_sender.id
   order by ci.id asc
     for update;
  for v_elem in select jsonb_array_elements(v_items_arg)
  loop
    if jsonb_typeof(v_elem) <> 'object' then
      return jsonb_build_object('ok', false, 'code', 'INVALID_ITEMS', 'error', 'INVALID_ITEMS');
    end if;
    v_req_row_id := null;
    if v_elem ? 'character_item_id' and jsonb_typeof(v_elem->'character_item_id') in ('number', 'string') and (v_elem->>'character_item_id') ~ '^\d+$' then
      v_req_row_id := (v_elem->>'character_item_id')::bigint;
    elsif v_elem ? 'item_row_id' and jsonb_typeof(v_elem->'item_row_id') in ('number', 'string') and (v_elem->>'item_row_id') ~ '^\d+$' then
      v_req_row_id := (v_elem->>'item_row_id')::bigint;
    elsif v_elem ? 'id' and jsonb_typeof(v_elem->'id') in ('number', 'string') and (v_elem->>'id') ~ '^\d+$' then
      v_req_row_id := (v_elem->>'id')::bigint;
    end if;
    v_req_bag_slot := null;
    if v_elem ? 'bag_slot' and jsonb_typeof(v_elem->'bag_slot') in ('number', 'string') and (v_elem->>'bag_slot') ~ '^-?\d+$' then
      v_req_bag_slot := (v_elem->>'bag_slot')::smallint;
    end if;
    v_req_item_id := nullif(trim(coalesce(v_elem->>'item_id', '')), '');
    if v_req_item_id = 'bound_abyss_crystal' then
      return jsonb_build_object('ok', false, 'code', 'ITEM_BOUND', 'error', 'ITEM_BOUND', 'item_id', v_req_item_id);
    end if;
    v_req_enhance := null;
    if v_elem ? 'enhance' and jsonb_typeof(v_elem->'enhance') = 'number' then
      v_req_enhance := (v_elem->>'enhance')::int;
    elsif v_elem ? 'enchant' and jsonb_typeof(v_elem->'enchant') = 'number' then
      v_req_enhance := (v_elem->>'enchant')::int;
    end if;
    v_req_has_affix_key := (v_elem ? 'affix_id');
    v_req_affix_id := nullif(lower(trim(coalesce(v_elem->>'affix_id', ''))), '');
    v_req_qty := coalesce((v_elem->>'qty')::int, 1);
    if v_req_qty <= 0 or v_req_qty > 9999 then
      return jsonb_build_object('ok', false, 'code', 'INVALID_ITEM_QTY', 'error', 'INVALID_ITEM_QTY');
    end if;
    if v_req_row_id is not null then
      select *
        into v_ci
        from public.character_items ci
       where ci.id = v_req_row_id
         and ci.character_id = v_sender.id;
      if not found then
        return jsonb_build_object('ok', false, 'code', 'ITEM_NOT_OWNED', 'error', 'ITEM_NOT_OWNED');
      end if;
      if v_ci.equipped = true then
        return jsonb_build_object('ok', false, 'code', 'ITEM_EQUIPPED', 'error', 'ITEM_EQUIPPED', 'item_id', v_ci.item_id);
      end if;
    elsif v_req_bag_slot is not null then
      select *
        into v_ci
        from public.character_items ci
       where ci.character_id = v_sender.id
         and ci.equipped = false
         and ci.bag_slot = v_req_bag_slot
       order by ci.id asc
       limit 1;
      if not found then
        return jsonb_build_object('ok', false, 'code', 'ITEM_NOT_OWNED', 'error', 'ITEM_NOT_OWNED');
      end if;
    elsif v_req_item_id is not null then
      select *
        into v_ci
        from public.character_items ci
       where ci.character_id = v_sender.id
         and ci.equipped = false
         and coalesce(ci.bag_slot, 0) < 100
         and ci.item_id = v_req_item_id
         and (v_req_enhance is null or ci.enhance = v_req_enhance)
         and (not v_req_has_affix_key or ci.affix_id is not distinct from v_req_affix_id)
         and not (ci.id = any(v_used_row_ids))
       order by ci.bag_slot asc nulls last, ci.id asc
       limit 1;
      if not found then
        if exists (
          select 1
            from public.character_items eci
           where eci.character_id = v_sender.id
             and eci.equipped = true
             and eci.item_id = v_req_item_id
             and (v_req_enhance is null or eci.enhance = v_req_enhance)
        ) then
          return jsonb_build_object('ok', false, 'code', 'ITEM_EQUIPPED', 'error', 'ITEM_EQUIPPED', 'item_id', v_req_item_id);
        end if;
        return jsonb_build_object('ok', false, 'code', 'ITEM_NOT_OWNED', 'error', 'ITEM_NOT_OWNED', 'item_id', v_req_item_id);
      end if;
    else
      return jsonb_build_object('ok', false, 'code', 'INVALID_ITEMS', 'error', 'INVALID_ITEMS');
    end if;
    if coalesce(v_ci.bag_slot, 0) >= 100 then
      return jsonb_build_object('ok', false, 'code', 'ITEM_IN_WAREHOUSE', 'error', 'ITEM_IN_WAREHOUSE');
    end if;
    if v_ci.bound = true or v_ci.item_id = 'bound_abyss_crystal' then
      return jsonb_build_object('ok', false, 'code', 'ITEM_BOUND', 'error', 'ITEM_BOUND', 'item_id', v_ci.item_id);
    end if;
    if v_req_item_id is not null and v_ci.item_id <> v_req_item_id then
      return jsonb_build_object('ok', false, 'code', 'ITEM_MISMATCH', 'error', 'ITEM_MISMATCH');
    end if;
    if v_req_enhance is not null and v_ci.enhance <> v_req_enhance then
      return jsonb_build_object('ok', false, 'code', 'ITEM_MISMATCH', 'error', 'ITEM_MISMATCH');
    end if;
    if v_ci.qty < v_req_qty then
      return jsonb_build_object(
        'ok', false,
        'code', 'INSUFFICIENT_ITEM_QTY',
        'error', 'INSUFFICIENT_ITEM_QTY',
        'available_qty', v_ci.qty,
        'requested_qty', v_req_qty
      );
    end if;
    if v_ci.id = any(v_used_row_ids) or (v_ci.bag_slot is not null and v_ci.bag_slot = any(v_used_bag_slots)) then
      return jsonb_build_object('ok', false, 'code', 'DUPLICATE_ATTACHMENT', 'error', 'DUPLICATE_ATTACHMENT');
    end if;
    v_used_row_ids := array_append(v_used_row_ids, v_ci.id);
    if v_ci.bag_slot is not null then
      v_used_bag_slots := array_append(v_used_bag_slots, v_ci.bag_slot);
    end if;
    v_is_equip := (
      v_ci.equip_slot is not null
      or v_ci.enhance > 0
      or v_ci.affix_id is not null
      or coalesce(v_ci.bag_slot, 0) between 50 and 99
    );
    v_escrow_items := v_escrow_items || jsonb_build_array(
      jsonb_build_object(
        'src_row_id', v_ci.id,
        'src_qty', v_ci.qty,
        'item_id', v_ci.item_id,
        'enhance', v_ci.enhance,
        'qty', v_req_qty,
        'equip_slot', v_ci.equip_slot,
        'durability', v_ci.durability,
        'affix_id', v_ci.affix_id,
        'is_equipment', v_is_equip
      )
    );
  end loop;
  v_new_sender_cur := v_sender_char.cur - v_attach_cur;
  if v_attach_cur > 0 then
    update public.characters
       set cur = v_new_sender_cur,
           updated_at = v_now
     where id = v_sender.id;
  end if;
  for v_entry in select jsonb_array_elements(v_escrow_items)
  loop
    if (v_entry->>'src_qty')::int = (v_entry->>'qty')::int then
      delete from public.character_items
       where id = (v_entry->>'src_row_id')::bigint
         and character_id = v_sender.id;
    else
      update public.character_items
         set qty = qty - (v_entry->>'qty')::int
       where id = (v_entry->>'src_row_id')::bigint
         and character_id = v_sender.id;
    end if;
  end loop;
  insert into public.mails (
    room_code,
    from_character_id,
    to_character_id,
    sender_character_id,
    recipient_character_id,
    sender_name,
    recipient_name,
    subject,
    title,
    body,
    cur_amount,
    attached_cur,
    is_read,
    read_at,
    claimed_at,
    deleted_at,
    status,
    created_at,
    updated_at
  )
  values (
    v_sender.room_code,
    v_sender.id,
    v_recipient.id,
    v_sender.id,
    v_recipient.id,
    v_sender.name,
    v_recipient.name,
    v_clean_title,
    v_clean_title,
    v_clean_body,
    v_attach_cur,
    v_attach_cur,
    false,
    null,
    null,
    null,
    'unread',
    v_now,
    v_now
  )
  returning id into v_mail_id;
  for v_entry in select jsonb_array_elements(v_escrow_items)
  loop
    v_clean_affix := nullif(lower(trim(coalesce(v_entry->>'affix_id', ''))), '');
    if v_clean_affix is not null and v_clean_affix not in (
         'keen', 'fierce', 'sturdy', 'vital', 'arcane', 'vampiric', 'avarice', 'warding'
       ) then
      v_clean_affix := null;
    end if;

    insert into public.mail_items (
      mail_id,
      item_row_id,
      item_id,
      enhance,
      qty,
      equip_slot,
      durability,
      bound,
      affix_id,
      meta,
      created_at
    )
    values (
      v_mail_id,
      null,
      v_entry->>'item_id',
      (v_entry->>'enhance')::smallint,
      (v_entry->>'qty')::int,
      nullif(v_entry->>'equip_slot', ''),
      (v_entry->>'durability')::smallint,
      false,
      v_clean_affix,
      jsonb_build_object(
        'is_equipment', (v_entry->>'is_equipment')::boolean,
        'equip_slot', nullif(v_entry->>'equip_slot', ''),
        'durability', (v_entry->>'durability')::int,
        'affix_id', v_clean_affix
      ),
      v_now
    );
  end loop;
  insert into public.audit_log (rpc_name, actor_character_id, payload, ok)
  values (
    'api_mail_send',
    v_sender.id,
    jsonb_build_object(
      'mail_id', v_mail_id,
      'sender_character_id', v_sender.id,
      'recipient_character_id', v_recipient.id,
      'attached_cur', v_attach_cur,
      'sender_cur_before', v_sender_char.cur,
      'sender_cur_after', v_new_sender_cur,
      'item_count', jsonb_array_length(v_escrow_items)
    ),
    true
  );
  return jsonb_build_object(
    'ok', true,
    'mail_id', v_mail_id,
    'sender_cur_after', v_new_sender_cur,
    'mail', jsonb_build_object(
      'id', v_mail_id,
      'sender_character_id', v_sender.id,
      'sender_name', v_sender.name,
      'recipient_character_id', v_recipient.id,
      'recipient_name', v_recipient.name,
      'title', v_clean_title,
      'body', v_clean_body,
      'attached_cur', v_attach_cur,
      'is_read', false,
      'claimed_at', null,
      'status', 'unread',
      'has_attachments', (v_attach_cur > 0 or jsonb_array_length(v_escrow_items) > 0),
      'can_claim', (v_attach_cur > 0 or jsonb_array_length(v_escrow_items) > 0),
      'items', (
        select coalesce(
                 jsonb_agg(
                   jsonb_build_object(
                     'item_id', e->>'item_id',
                     'qty', (e->>'qty')::int,
                     'enhance', (e->>'enhance')::int,
                     'equip_slot', nullif(e->>'equip_slot', ''),
                     'affix_id', nullif(e->>'affix_id', '')
                   )
                 ),
                 '[]'::jsonb
               )
          from jsonb_array_elements(v_escrow_items) as e
      ),
      'created_at', v_now
    )
  );
end;
$$;

create or replace function public.api_mail_list(
  p_session_token text,
  p_box text default 'inbox',
  p_limit integer default 50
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
  v_box text := lower(trim(coalesce(p_box, 'inbox')));
  v_lim int := least(greatest(coalesce(p_limit, 50), 1), 100);
  v_mails jsonb := '[]'::jsonb;
begin
  if v_token = '' then
    return jsonb_build_object('ok', false, 'code', 'INVALID_SESSION', 'error', 'INVALID_SESSION');
  end if;

  if v_box not in ('inbox', 'sent') then
    return jsonb_build_object('ok', false, 'code', 'INVALID_BOX', 'error', 'INVALID_BOX');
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

  select coalesce(
           jsonb_agg(row_json order by row_created_at desc, row_id desc),
           '[]'::jsonb
         )
    into v_mails
    from (
      select
        m.id as row_id,
        m.created_at as row_created_at,
        jsonb_build_object(
          'id', m.id,
          'mail_id', m.id,
          'sender_character_id', coalesce(m.sender_character_id, m.from_character_id),
          'sender_name', coalesce(nullif(m.sender_name, ''), sc.name, ''),
          'recipient_character_id', coalesce(m.recipient_character_id, m.to_character_id),
          'recipient_name', coalesce(nullif(m.recipient_name, ''), rc.name, ''),
          'title', coalesce(nullif(m.title, ''), m.subject, ''),
          'body', m.body,
          'attached_cur', greatest(0, coalesce(m.attached_cur, m.cur_amount, 0)),
          'cur', greatest(0, coalesce(m.attached_cur, m.cur_amount, 0)),
          'items', coalesce(mi_agg.items_json, '[]'::jsonb),
          'is_read', m.is_read,
          'read_at', m.read_at,
          'claimed_at', m.claimed_at,
          'status', m.status,
          'has_attachments', (
            greatest(0, coalesce(m.attached_cur, m.cur_amount, 0)) > 0
            or coalesce(mi_agg.item_count, 0) > 0
          ),
          'can_claim', (
            (
              greatest(0, coalesce(m.attached_cur, m.cur_amount, 0)) > 0
              or coalesce(mi_agg.item_count, 0) > 0
            )
            and m.claimed_at is null
            and m.deleted_at is null
            and coalesce(m.recipient_character_id, m.to_character_id) = v_caller.id
          ),
          'created_at', m.created_at
        ) as row_json
      from public.mails m
      left join public.characters sc on sc.id = coalesce(m.sender_character_id, m.from_character_id)
      left join public.characters rc on rc.id = coalesce(m.recipient_character_id, m.to_character_id)
      left join lateral (
        select
          count(*)::int as item_count,
          coalesce(
            jsonb_agg(
              jsonb_build_object(
                'id', mi.id,
                'item_id', mi.item_id,
                'qty', mi.qty,
                'enhance', mi.enhance,
                'enchant', mi.enhance,
                'equip_slot', mi.equip_slot,
                'durability', mi.durability,
                'affix_id', coalesce(mi.affix_id, nullif(mi.meta->>'affix_id', ''))
              )
              order by mi.id asc
            ),
            '[]'::jsonb
          ) as items_json
        from public.mail_items mi
        where mi.mail_id = m.id
      ) mi_agg on true
      where (
        (
          v_box = 'inbox'
          and coalesce(m.recipient_character_id, m.to_character_id) = v_caller.id
          and m.deleted_at is null
          and m.status <> 'deleted'
        )
        or (
          v_box = 'sent'
          and coalesce(m.sender_character_id, m.from_character_id) = v_caller.id
        )
      )
      order by m.created_at desc, m.id desc
      limit v_lim
    ) sub;

  return jsonb_build_object(
    'ok', true,
    'box', v_box,
    'mails', v_mails
  );
end;
$$;

create or replace function public.api_mail_read(
  p_session_token text,
  p_mail_id uuid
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
  v_mail public.mails%rowtype;
  v_sender_id uuid;
  v_recip_id uuid;
  v_sender_name text;
  v_recip_name text;
  v_items_json jsonb := '[]'::jsonb;
  v_item_count int := 0;
  v_att_cur bigint := 0;
  v_has_att boolean := false;
  v_now timestamptz := now();
begin
  if v_token = '' then
    return jsonb_build_object('ok', false, 'code', 'INVALID_SESSION', 'error', 'INVALID_SESSION');
  end if;

  if p_mail_id is null then
    return jsonb_build_object('ok', false, 'code', 'INVALID_MAIL', 'error', 'INVALID_MAIL');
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
    return jsonb_build_object('ok', false, 'code', 'INVALID_SESSION', 'error', 'INVALID_SESSION');
  end if;

  select *
    into v_mail
    from public.mails m
   where m.id = p_mail_id
     for update;

  if not found then
    return jsonb_build_object('ok', false, 'code', 'MAIL_NOT_FOUND', 'error', 'MAIL_NOT_FOUND');
  end if;

  v_sender_id := coalesce(v_mail.sender_character_id, v_mail.from_character_id);
  v_recip_id := coalesce(v_mail.recipient_character_id, v_mail.to_character_id);

  if v_caller.id is distinct from v_sender_id and v_caller.id is distinct from v_recip_id then
    return jsonb_build_object('ok', false, 'code', 'FORBIDDEN', 'error', 'FORBIDDEN');
  end if;

  if v_caller.id = v_recip_id and (v_mail.deleted_at is not null or v_mail.status = 'deleted') then
    return jsonb_build_object('ok', false, 'code', 'MAIL_DELETED', 'error', 'MAIL_DELETED');
  end if;

  if v_caller.id = v_recip_id and (v_mail.is_read = false or v_mail.read_at is null) then
    update public.mails
       set is_read = true,
           read_at = coalesce(read_at, v_now),
           status = case when status in ('unread', 'pending') then 'read' else status end,
           updated_at = v_now
     where id = p_mail_id
     returning * into v_mail;
  end if;

  select coalesce(nullif(v_mail.sender_name, ''), c.name, '')
    into v_sender_name
    from public.characters c
   where c.id = v_sender_id;
  v_sender_name := coalesce(v_sender_name, v_mail.sender_name, '');

  select coalesce(nullif(v_mail.recipient_name, ''), c.name, '')
    into v_recip_name
    from public.characters c
   where c.id = v_recip_id;
  v_recip_name := coalesce(v_recip_name, v_mail.recipient_name, '');

  select count(*)::int,
         coalesce(
           jsonb_agg(
             jsonb_build_object(
               'id', mi.id,
               'item_id', mi.item_id,
               'qty', mi.qty,
               'enhance', mi.enhance,
               'enchant', mi.enhance,
               'equip_slot', mi.equip_slot,
               'durability', mi.durability,
               'affix_id', coalesce(mi.affix_id, nullif(mi.meta->>'affix_id', ''))
             )
             order by mi.id asc
           ),
           '[]'::jsonb
         )
    into v_item_count, v_items_json
    from public.mail_items mi
   where mi.mail_id = p_mail_id;

  v_att_cur := greatest(0, coalesce(v_mail.attached_cur, v_mail.cur_amount, 0));
  v_has_att := (v_att_cur > 0 or v_item_count > 0);

  return jsonb_build_object(
    'ok', true,
    'mail', jsonb_build_object(
      'id', v_mail.id,
      'mail_id', v_mail.id,
      'sender_character_id', v_sender_id,
      'sender_name', v_sender_name,
      'recipient_character_id', v_recip_id,
      'recipient_name', v_recip_name,
      'title', coalesce(nullif(v_mail.title, ''), v_mail.subject, ''),
      'body', v_mail.body,
      'attached_cur', v_att_cur,
      'cur', v_att_cur,
      'items', v_items_json,
      'is_read', v_mail.is_read,
      'read_at', v_mail.read_at,
      'claimed_at', v_mail.claimed_at,
      'status', v_mail.status,
      'has_attachments', v_has_att,
      'can_claim', (v_has_att and v_mail.claimed_at is null and v_mail.deleted_at is null and v_caller.id = v_recip_id),
      'created_at', v_mail.created_at
    )
  );
end;
$$;

create or replace function public.api_mail_claim(
  p_session_token text,
  p_mail_id uuid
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
  v_mail public.mails%rowtype;
  v_recip_id uuid;
  v_recip_char public.characters%rowtype;
  v_claim_cur bigint := 0;
  v_item_count int := 0;
  v_mi record;
  v_clean_affix text;
  v_is_equip boolean;
  v_next_slot smallint;
  v_existing_stack_id bigint;
  v_new_recip_cur bigint;
  v_claimed_items jsonb := '[]'::jsonb;
  v_now timestamptz := now();
begin
  if v_token = '' then
    return jsonb_build_object('ok', false, 'claimed', false, 'code', 'INVALID_SESSION', 'error', 'INVALID_SESSION');
  end if;

  if p_mail_id is null then
    return jsonb_build_object('ok', false, 'claimed', false, 'code', 'INVALID_MAIL', 'error', 'INVALID_MAIL');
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
    return jsonb_build_object('ok', false, 'claimed', false, 'code', 'INVALID_SESSION', 'error', 'INVALID_SESSION');
  end if;

  select *
    into v_mail
    from public.mails m
   where m.id = p_mail_id
     for update;

  if not found then
    return jsonb_build_object('ok', false, 'claimed', false, 'code', 'MAIL_NOT_FOUND', 'error', 'MAIL_NOT_FOUND');
  end if;

  v_recip_id := coalesce(v_mail.recipient_character_id, v_mail.to_character_id);
  if v_caller_id is distinct from v_recip_id then
    return jsonb_build_object(
      'ok', false,
      'claimed', false,
      'code', 'FORBIDDEN_NOT_RECIPIENT',
      'error', 'FORBIDDEN_NOT_RECIPIENT'
    );
  end if;

  if v_mail.deleted_at is not null or v_mail.status = 'deleted' then
    return jsonb_build_object(
      'ok', false,
      'claimed', false,
      'code', 'MAIL_DELETED',
      'error', 'MAIL_DELETED'
    );
  end if;

  if v_mail.claimed_at is not null then
    return jsonb_build_object(
      'ok', false,
      'claimed', false,
      'already_claimed', true,
      'code', 'MAIL_ALREADY_CLAIMED',
      'error', 'MAIL_ALREADY_CLAIMED'
    );
  end if;

  v_claim_cur := greatest(0, coalesce(v_mail.attached_cur, v_mail.cur_amount, 0));
  select count(*)::int
    into v_item_count
    from public.mail_items mi
   where mi.mail_id = p_mail_id;

  if v_claim_cur = 0 and v_item_count = 0 then
    return jsonb_build_object(
      'ok', false,
      'claimed', false,
      'code', 'NO_ATTACHMENTS',
      'error', 'NO_ATTACHMENTS'
    );
  end if;

  select *
    into v_recip_char
    from public.characters c
   where c.id = v_recip_id
     and c.deleted_at is null
     for update;

  if not found then
    return jsonb_build_object('ok', false, 'claimed', false, 'code', 'INVALID_SESSION', 'error', 'INVALID_SESSION');
  end if;

  perform 1
    from public.character_items ci
   where ci.character_id = v_recip_id
   order by ci.id asc
     for update;

  begin
    v_new_recip_cur := v_recip_char.cur + v_claim_cur;
    if v_claim_cur > 0 then
      update public.characters
         set cur = v_new_recip_cur,
             updated_at = v_now
       where id = v_recip_id;
    end if;

    for v_mi in
      select
        mi.id,
        mi.item_id,
        mi.qty,
        mi.enhance,
        mi.equip_slot,
        mi.durability,
        mi.affix_id,
        mi.meta
      from public.mail_items mi
      where mi.mail_id = p_mail_id
      order by mi.id asc
    loop
      v_clean_affix := nullif(
        lower(trim(coalesce(v_mi.affix_id, nullif(v_mi.meta->>'affix_id', ''), ''))),
        ''
      );
      if v_clean_affix is not null and v_clean_affix not in (
           'keen', 'fierce', 'sturdy', 'vital', 'arcane', 'vampiric', 'avarice', 'warding'
         ) then
        v_clean_affix := null;
      end if;

      v_is_equip := (
        v_mi.equip_slot is not null
        or v_mi.enhance > 0
        or v_clean_affix is not null
        or coalesce((v_mi.meta->>'is_equipment')::boolean, false)
      );

      if v_is_equip then
        select s::smallint
          into v_next_slot
          from generate_series(50, 99) as s
         where not exists (
                 select 1
                   from public.character_items rci
                  where rci.character_id = v_recip_id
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
          v_recip_id,
          v_mi.item_id,
          v_mi.enhance,
          v_mi.qty,
          v_next_slot,
          v_mi.equip_slot,
          false,
          v_mi.durability,
          false,
          v_clean_affix
        );
      else
        select rci.id
          into v_existing_stack_id
          from public.character_items rci
         where rci.character_id = v_recip_id
           and rci.equipped = false
           and rci.equip_slot is null
           and rci.enhance = 0
           and rci.bound = false
           and rci.affix_id is null
           and coalesce(rci.bag_slot, 0) between 0 and 49
           and rci.item_id = v_mi.item_id
         order by rci.bag_slot asc nulls last, rci.id asc
         limit 1;

        if v_existing_stack_id is not null then
          update public.character_items
             set qty = qty + v_mi.qty
           where id = v_existing_stack_id;
        else
          select s::smallint
            into v_next_slot
            from generate_series(0, 49) as s
           where not exists (
                   select 1
                     from public.character_items rci
                    where rci.character_id = v_recip_id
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
            v_recip_id,
            v_mi.item_id,
            0,
            v_mi.qty,
            v_next_slot,
            null,
            false,
            v_mi.durability,
            false,
            null
          );
        end if;
      end if;

      v_claimed_items := v_claimed_items || jsonb_build_array(
        jsonb_build_object(
          'item_id', v_mi.item_id,
          'qty', v_mi.qty,
          'enhance', v_mi.enhance,
          'enchant', v_mi.enhance,
          'equip_slot', v_mi.equip_slot,
          'affix_id', v_clean_affix
        )
      );
    end loop;

    update public.mails
       set claimed_at = v_now,
           is_read = true,
           read_at = coalesce(read_at, v_now),
           status = 'claimed',
           updated_at = v_now
     where id = p_mail_id;

    insert into public.audit_log (rpc_name, actor_character_id, payload, ok)
    values (
      'api_mail_claim',
      v_recip_id,
      jsonb_build_object(
        'mail_id', p_mail_id,
        'claimed_cur', v_claim_cur,
        'recipient_cur_before', v_recip_char.cur,
        'recipient_cur_after', v_new_recip_cur,
        'claimed_items', v_claimed_items
      ),
      true
    );
  exception
    when sqlstate 'P0001' then
      return jsonb_build_object(
        'ok', false,
        'claimed', false,
        'code', 'RECEIVER_BAG_FULL',
        'error', 'RECEIVER_BAG_FULL'
      );
  end;

  return jsonb_build_object(
    'ok', true,
    'mail_id', p_mail_id,
    'claimed', true,
    'already_claimed', false,
    'claimed_cur', v_claim_cur,
    'recipient_cur_after', v_new_recip_cur,
    'claimed_items', v_claimed_items
  );
end;
$$;

-- ----------------------------------------------------------------------------
-- 6) 1:1 거래 제시 등록·조회 RPC 2종: affix_id 정밀 식별 및 실시간 노출
-- ----------------------------------------------------------------------------
create or replace function public.api_trade_set_offer(
  p_session_token text,
  p_trade_id uuid,
  p_cur bigint default 0,
  p_items jsonb default '[]'::jsonb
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
  v_caller_char public.characters%rowtype;
  v_init_id uuid;
  v_part_id uuid;
  v_is_initiator boolean := false;
  v_offer_cur bigint := coalesce(p_cur, 0);
  v_items_arg jsonb := coalesce(p_items, '[]'::jsonb);
  v_elem jsonb;
  v_req_row_id bigint;
  v_req_bag_slot smallint;
  v_req_item_id text;
  v_req_enchant int;
  v_req_has_affix_key boolean;
  v_req_affix_id text;
  v_req_qty int;
  v_ci public.character_items%rowtype;
  v_clean_affix text;
  v_used_row_ids bigint[] := array[]::bigint[];
  v_used_bag_slots smallint[] := array[]::smallint[];
  v_validated_rows jsonb := '[]'::jsonb;
  v_row_entry jsonb;
  v_new_version int;
  v_now timestamptz := now();
begin
  if v_token = '' then
    return jsonb_build_object('ok', false, 'code', 'INVALID_SESSION', 'error', 'Invalid or expired session token');
  end if;
  if p_trade_id is null then
    return jsonb_build_object('ok', false, 'code', 'INVALID_TRADE', 'error', 'Trade id is required');
  end if;
  if v_offer_cur < 0 or v_offer_cur > 999999999 then
    return jsonb_build_object('ok', false, 'code', 'INVALID_AMOUNT', 'error', 'Invalid Cronia amount');
  end if;
  if jsonb_typeof(v_items_arg) <> 'array' or jsonb_array_length(v_items_arg) > 12 then
    return jsonb_build_object('ok', false, 'code', 'INVALID_ITEMS', 'error', 'p_items must be an array of at most 12 items');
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
  if v_trade.status <> 'active' then
    return jsonb_build_object('ok', false, 'code', 'TRADE_NOT_ACTIVE', 'status', v_trade.status, 'error', 'Offers can only be modified while trade is active');
  end if;
  select *
    into v_caller_char
    from public.characters c
   where c.id = v_caller_id
     and c.deleted_at is null
     for update;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'INVALID_SESSION', 'error', 'Character not found');
  end if;
  if v_offer_cur > v_caller_char.cur then
    return jsonb_build_object(
      'ok', false,
      'code', 'INSUFFICIENT_CURRENCY',
      'available_cur', v_caller_char.cur,
      'requested_cur', v_offer_cur,
      'error', 'Offered Cronia exceeds current holdings'
    );
  end if;
  perform 1
    from public.character_items ci
   where ci.character_id = v_caller_id
   order by ci.id asc
     for update;
  for v_elem in select jsonb_array_elements(v_items_arg)
  loop
    if jsonb_typeof(v_elem) <> 'object' then
      return jsonb_build_object('ok', false, 'code', 'INVALID_ITEMS', 'error', 'Each offered item must be a JSON object');
    end if;
    v_req_row_id := null;
    if v_elem ? 'character_item_id' and jsonb_typeof(v_elem->'character_item_id') in ('number', 'string') and (v_elem->>'character_item_id') ~ '^\d+$' then
      v_req_row_id := (v_elem->>'character_item_id')::bigint;
    elsif v_elem ? 'item_row_id' and jsonb_typeof(v_elem->'item_row_id') in ('number', 'string') and (v_elem->>'item_row_id') ~ '^\d+$' then
      v_req_row_id := (v_elem->>'item_row_id')::bigint;
    elsif v_elem ? 'id' and jsonb_typeof(v_elem->'id') in ('number', 'string') and (v_elem->>'id') ~ '^\d+$' then
      v_req_row_id := (v_elem->>'id')::bigint;
    end if;
    v_req_bag_slot := null;
    if v_elem ? 'bag_slot' and jsonb_typeof(v_elem->'bag_slot') in ('number', 'string') and (v_elem->>'bag_slot') ~ '^-?\d+$' then
      v_req_bag_slot := (v_elem->>'bag_slot')::smallint;
    end if;
    v_req_item_id := nullif(trim(coalesce(v_elem->>'item_id', '')), '');
    if v_req_item_id = 'bound_abyss_crystal' then
      return jsonb_build_object('ok', false, 'code', 'ITEM_BOUND', 'item_id', v_req_item_id, 'error', 'Bound items cannot be traded');
    end if;
    v_req_enchant := null;
    if v_elem ? 'enchant' and jsonb_typeof(v_elem->'enchant') = 'number' then
      v_req_enchant := (v_elem->>'enchant')::int;
    elsif v_elem ? 'enhance' and jsonb_typeof(v_elem->'enhance') = 'number' then
      v_req_enchant := (v_elem->>'enhance')::int;
    end if;
    v_req_has_affix_key := (v_elem ? 'affix_id');
    v_req_affix_id := nullif(lower(trim(coalesce(v_elem->>'affix_id', ''))), '');
    v_req_qty := coalesce((v_elem->>'qty')::int, 1);
    if v_req_qty <= 0 or v_req_qty > 9999 then
      return jsonb_build_object('ok', false, 'code', 'INVALID_ITEM_QTY', 'error', 'Item qty must be between 1 and 9999');
    end if;
    if v_req_row_id is not null then
      select *
        into v_ci
        from public.character_items ci
       where ci.id = v_req_row_id
         and ci.character_id = v_caller_id;
      if not found then
        return jsonb_build_object('ok', false, 'code', 'ITEM_NOT_OWNED', 'character_item_id', v_req_row_id, 'error', 'Caller does not own this item');
      end if;
      if v_ci.equipped = true then
        return jsonb_build_object('ok', false, 'code', 'ITEM_EQUIPPED', 'character_item_id', v_ci.id, 'item_id', v_ci.item_id, 'error', 'Equipped items cannot be traded');
      end if;
    elsif v_req_bag_slot is not null then
      select *
        into v_ci
        from public.character_items ci
       where ci.character_id = v_caller_id
         and ci.equipped = false
         and ci.bag_slot = v_req_bag_slot
       order by ci.id asc
       limit 1;
      if not found then
        return jsonb_build_object('ok', false, 'code', 'ITEM_NOT_OWNED', 'bag_slot', v_req_bag_slot, 'error', 'No bag item found in slot');
      end if;
    elsif v_req_item_id is not null then
      select *
        into v_ci
        from public.character_items ci
       where ci.character_id = v_caller_id
         and ci.equipped = false
         and coalesce(ci.bag_slot, 0) < 100
         and ci.item_id = v_req_item_id
         and (v_req_enchant is null or ci.enhance = v_req_enchant)
         and (not v_req_has_affix_key or ci.affix_id is not distinct from v_req_affix_id)
         and not (ci.id = any(v_used_row_ids))
       order by ci.bag_slot asc nulls last, ci.id asc
       limit 1;
      if not found then
        if exists (
          select 1
            from public.character_items eci
           where eci.character_id = v_caller_id
             and eci.equipped = true
             and eci.item_id = v_req_item_id
             and (v_req_enchant is null or eci.enhance = v_req_enchant)
        ) then
          return jsonb_build_object('ok', false, 'code', 'ITEM_EQUIPPED', 'item_id', v_req_item_id, 'error', 'Equipped items cannot be traded');
        end if;
        return jsonb_build_object('ok', false, 'code', 'ITEM_NOT_OWNED', 'item_id', v_req_item_id, 'error', 'Matching unequipped item not found in inventory');
      end if;
    else
      return jsonb_build_object('ok', false, 'code', 'INVALID_ITEMS', 'error', 'Item identifier (character_item_id, bag_slot, or item_id) is required');
    end if;
    if coalesce(v_ci.bag_slot, 0) >= 100 then
      return jsonb_build_object('ok', false, 'code', 'ITEM_IN_WAREHOUSE', 'character_item_id', v_ci.id, 'error', 'Warehouse items must be withdrawn to bag before trading');
    end if;
    if v_ci.bound = true or v_ci.item_id = 'bound_abyss_crystal' then
      return jsonb_build_object('ok', false, 'code', 'ITEM_BOUND', 'character_item_id', v_ci.id, 'item_id', v_ci.item_id, 'error', 'Bound items cannot be traded');
    end if;
    if v_req_item_id is not null and v_ci.item_id <> v_req_item_id then
      return jsonb_build_object('ok', false, 'code', 'ITEM_MISMATCH', 'error', 'Item id does not match inventory row');
    end if;
    if v_req_enchant is not null and v_ci.enhance <> v_req_enchant then
      return jsonb_build_object('ok', false, 'code', 'ITEM_MISMATCH', 'error', 'Item enchant level does not match inventory row');
    end if;
    if v_ci.qty < v_req_qty then
      return jsonb_build_object(
        'ok', false,
        'code', 'INSUFFICIENT_ITEM_QTY',
        'available_qty', v_ci.qty,
        'requested_qty', v_req_qty,
        'error', 'Insufficient item quantity'
      );
    end if;
    if v_ci.id = any(v_used_row_ids) or (v_ci.bag_slot is not null and v_ci.bag_slot = any(v_used_bag_slots)) then
      return jsonb_build_object('ok', false, 'code', 'DUPLICATE_TRADE_ITEM', 'character_item_id', v_ci.id, 'error', 'Cannot register the same inventory slot twice in one trade');
    end if;
    v_used_row_ids := array_append(v_used_row_ids, v_ci.id);
    if v_ci.bag_slot is not null then
      v_used_bag_slots := array_append(v_used_bag_slots, v_ci.bag_slot);
    end if;
    v_validated_rows := v_validated_rows || jsonb_build_array(
      jsonb_build_object(
        'character_item_id', v_ci.id,
        'item_id', v_ci.item_id,
        'enhance', v_ci.enhance,
        'qty', v_req_qty,
        'equip_slot', v_ci.equip_slot,
        'bag_slot', v_ci.bag_slot,
        'durability', v_ci.durability,
        'affix_id', v_ci.affix_id,
        'bound', false
      )
    );
  end loop;
  delete from public.trade_items
   where trade_id = p_trade_id
     and coalesce(owner_character_id, from_character_id) = v_caller_id;
  for v_row_entry in select jsonb_array_elements(v_validated_rows)
  loop
    v_clean_affix := nullif(lower(trim(coalesce(v_row_entry->>'affix_id', ''))), '');
    if v_clean_affix is not null and v_clean_affix not in (
         'keen', 'fierce', 'sturdy', 'vital', 'arcane', 'vampiric', 'avarice', 'warding'
       ) then
      v_clean_affix := null;
    end if;

    insert into public.trade_items (
      trade_id,
      from_character_id,
      owner_character_id,
      item_row_id,
      character_item_id,
      item_id,
      enhance,
      enchant,
      qty,
      cur_amount,
      equip_slot,
      bag_slot,
      durability,
      bound,
      affix_id,
      created_at
    )
    values (
      p_trade_id,
      v_caller_id,
      v_caller_id,
      (v_row_entry->>'character_item_id')::bigint,
      (v_row_entry->>'character_item_id')::bigint,
      v_row_entry->>'item_id',
      (v_row_entry->>'enhance')::smallint,
      (v_row_entry->>'enhance')::smallint,
      (v_row_entry->>'qty')::int,
      0,
      nullif(v_row_entry->>'equip_slot', ''),
      case when v_row_entry ? 'bag_slot' and jsonb_typeof(v_row_entry->'bag_slot') <> 'null'
        then (v_row_entry->>'bag_slot')::smallint
        else null
      end,
      (v_row_entry->>'durability')::smallint,
      false,
      v_clean_affix,
      v_now
    );
  end loop;
  v_new_version := coalesce(v_trade.offer_version, 0) + 1;
  if v_is_initiator then
    update public.trades
       set initiator_cur = v_offer_cur,
           a_cur = v_offer_cur,
           initiator_confirmed = false,
           partner_confirmed = false,
           a_locked = false,
           b_locked = false,
           offer_version = v_new_version,
           updated_at = v_now
     where id = p_trade_id;
  else
    update public.trades
       set partner_cur = v_offer_cur,
           b_cur = v_offer_cur,
           initiator_confirmed = false,
           partner_confirmed = false,
           a_locked = false,
           b_locked = false,
           offer_version = v_new_version,
           updated_at = v_now
     where id = p_trade_id;
  end if;
  insert into public.audit_log (rpc_name, actor_character_id, payload, ok)
  values (
    'api_trade_set_offer',
    v_caller_id,
    jsonb_build_object(
      'trade_id', p_trade_id,
      'cur', v_offer_cur,
      'item_count', jsonb_array_length(v_validated_rows),
      'offer_version', v_new_version
    ),
    true
  );
  return public.api_trade_get_state(v_token, p_trade_id)
    || jsonb_build_object(
      'trade_id', p_trade_id,
      'offer_version', v_new_version,
      'confirmations_reset', true
    );
end;
$$;

create or replace function public.api_trade_get_state(
  p_session_token text,
  p_trade_id uuid default null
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
  v_trade record;
  v_init_id uuid;
  v_part_id uuid;
  v_init_name text := '';
  v_part_name text := '';
  v_init_items jsonb := '[]'::jsonb;
  v_part_items jsonb := '[]'::jsonb;
begin
  if v_token = '' then
    return jsonb_build_object('ok', false, 'code', 'INVALID_SESSION', 'error', 'Invalid or expired session token');
  end if;

  v_token_hash := encode(extensions.digest(convert_to(v_token, 'UTF8'), 'sha256'), 'hex');

  select c.id, c.room_code, c.name, c.class_id, c.level, c.cur
    into v_caller
    from public.sessions s
    join public.characters c on c.id = s.character_id
   where s.token_hash = v_token_hash
     and s.expires_at > now()
     and c.deleted_at is null
   limit 1;

  if not found then
    return jsonb_build_object('ok', false, 'code', 'INVALID_SESSION', 'error', 'Invalid or expired session token');
  end if;

  if p_trade_id is not null then
    select t.*
      into v_trade
      from public.trades t
     where t.id = p_trade_id
     limit 1;

    if not found then
      return jsonb_build_object('ok', false, 'code', 'TRADE_NOT_FOUND', 'error', 'Trade not found');
    end if;

    v_init_id := coalesce(v_trade.initiator_character_id, v_trade.a_character_id);
    v_part_id := coalesce(v_trade.partner_character_id, v_trade.b_character_id);

    if v_caller.id <> v_init_id and v_caller.id <> v_part_id then
      return jsonb_build_object('ok', false, 'code', 'NOT_TRADE_PARTICIPANT', 'error', 'Caller is not a participant of this trade');
    end if;
  else
    select t.*
      into v_trade
      from public.trades t
     where t.status in ('requested', 'active')
       and (
         coalesce(t.initiator_character_id, t.a_character_id) = v_caller.id
         or coalesce(t.partner_character_id, t.b_character_id) = v_caller.id
       )
     order by t.updated_at desc
     limit 1;

    if not found then
      return jsonb_build_object(
        'ok', true,
        'character_id', v_caller.id,
        'trade', null,
        'initiator_items', '[]'::jsonb,
        'partner_items', '[]'::jsonb
      );
    end if;

    v_init_id := coalesce(v_trade.initiator_character_id, v_trade.a_character_id);
    v_part_id := coalesce(v_trade.partner_character_id, v_trade.b_character_id);
  end if;

  select coalesce(c.name, '')
    into v_init_name
    from public.characters c
   where c.id = v_init_id;

  select coalesce(c.name, '')
    into v_part_name
    from public.characters c
   where c.id = v_part_id;

  select coalesce(
           jsonb_agg(
             jsonb_build_object(
               'id', ti.id,
               'character_item_id', coalesce(ti.character_item_id, ti.item_row_id),
               'owner_character_id', coalesce(ti.owner_character_id, ti.from_character_id),
               'item_id', ti.item_id,
               'enchant', coalesce(ti.enchant, ti.enhance, 0),
               'enhance', coalesce(ti.enhance, ti.enchant, 0),
               'qty', ti.qty,
               'equip_slot', ti.equip_slot,
               'bag_slot', ti.bag_slot,
               'durability', ti.durability,
               'affix_id', coalesce(ti.affix_id, ci.affix_id)
             )
             order by ti.id asc
           ),
           '[]'::jsonb
         )
    into v_init_items
    from public.trade_items ti
    left join public.character_items ci on ci.id = coalesce(ti.character_item_id, ti.item_row_id)
   where ti.trade_id = v_trade.id
     and coalesce(ti.owner_character_id, ti.from_character_id) = v_init_id;

  select coalesce(
           jsonb_agg(
             jsonb_build_object(
               'id', ti.id,
               'character_item_id', coalesce(ti.character_item_id, ti.item_row_id),
               'owner_character_id', coalesce(ti.owner_character_id, ti.from_character_id),
               'item_id', ti.item_id,
               'enchant', coalesce(ti.enchant, ti.enhance, 0),
               'enhance', coalesce(ti.enhance, ti.enchant, 0),
               'qty', ti.qty,
               'equip_slot', ti.equip_slot,
               'bag_slot', ti.bag_slot,
               'durability', ti.durability,
               'affix_id', coalesce(ti.affix_id, ci.affix_id)
             )
             order by ti.id asc
           ),
           '[]'::jsonb
         )
    into v_part_items
    from public.trade_items ti
    left join public.character_items ci on ci.id = coalesce(ti.character_item_id, ti.item_row_id)
   where ti.trade_id = v_trade.id
     and coalesce(ti.owner_character_id, ti.from_character_id) = v_part_id;

  return jsonb_build_object(
    'ok', true,
    'character_id', v_caller.id,
    'trade', jsonb_build_object(
      'id', v_trade.id,
      'room_code', v_trade.room_code,
      'status', v_trade.status,
      'offer_version', v_trade.offer_version,
      'initiator_character_id', v_init_id,
      'initiator_name', v_init_name,
      'partner_character_id', v_part_id,
      'partner_name', v_part_name,
      'initiator_cur', v_trade.initiator_cur,
      'partner_cur', v_trade.partner_cur,
      'initiator_confirmed', v_trade.initiator_confirmed,
      'partner_confirmed', v_trade.partner_confirmed,
      'created_at', v_trade.created_at,
      'updated_at', v_trade.updated_at,
      'completed_at', v_trade.completed_at
    ),
    'initiator_items', v_init_items,
    'partner_items', v_part_items
  );
end;
$$;

notify pgrst, 'reload schema';
