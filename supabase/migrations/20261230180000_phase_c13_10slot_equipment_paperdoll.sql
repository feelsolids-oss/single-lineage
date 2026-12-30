-- ============================================================================
-- 20261230180000_phase_c13_10slot_equipment_paperdoll.sql
-- Phase C13: 10-슬롯 장비 확장 (무기·보조·투구·갑옷·망토·장갑·부츠·반지1·반지2·목걸이)
--            + 캐릭터 모형(페이퍼돌) 장비창 & 상점/스탯/저장 RPC 동기화
--   1) 20번째 신규 테이블 생성 0건 (활성 코어 18개 / 물리 19개 상한 엄수)
--   2) character_items / guild_warehouse_items equip_slot CHECK 제약 10-슬롯+ring 확장 (멱등)
--   3) 기존 망토(ar_cloak_1/ar_mcloak_1/cloak_ward) -> cloak, 부츠(ar_boots_1) -> boots 안전 이관
--   4) api_health: Phase C13 스키마 버전 갱신, shop_catalog_count = 44, equip_slot_count = 10
--      (C1~C12 메타 100% 보존)
--   5) calc_character_combat_stats: 기존 53종 + 신규 10-슬롯 장비 12종(총 65종) 스탯 동기화
--   6) api_shop_buy: 상점 카탈로그 44종(소모품 18종 + 장비 26종) 동기화 + C5/C7 가격 규칙 100% 보존
--   7) api_save_progress: 10-슬롯 equip_slot 검증(장착 시 ring1/ring2 분리 강제) 및
--      신규 영웅/전설 장비 요구 레벨(42/45/46/48/54) 검증 추가 (C1~C12 규칙 100% 보존)
--
-- [공유 Supabase 불가침 및 멱등성 선언]
-- - 타 앱 보호 테이블 8종은 조회·수정·삭제·권한 변경을 일절 수행하지 않는다.
-- - 모든 DDL/함수는 100% 멱등(DROP IF EXISTS + ADD / CREATE OR REPLACE)으로 작성한다.
-- - 모든 SECURITY DEFINER 함수는 SET search_path = public, extensions 를 명시한다.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 0) equip_slot CHECK 제약 10-슬롯(+가방 반지 공용 슬롯 'ring') 확장 및 레거시 데이터 안전 이관
-- ----------------------------------------------------------------------------
alter table public.character_items
  drop constraint if exists character_items_equip_slot_check;

alter table public.character_items
  add constraint character_items_equip_slot_check
  check (
    equip_slot is null
    or equip_slot in (
      'weapon', 'sub', 'helm', 'armor',
      'cloak', 'gloves', 'boots',
      'ring', 'ring1', 'ring2', 'necklace'
    )
  );

alter table public.guild_warehouse_items
  drop constraint if exists guild_warehouse_items_equip_slot_check;

alter table public.guild_warehouse_items
  add constraint guild_warehouse_items_equip_slot_check
  check (
    equip_slot is null
    or equip_slot in (
      'weapon', 'sub', 'helm', 'armor',
      'cloak', 'gloves', 'boots',
      'ring', 'ring1', 'ring2', 'necklace'
    )
  );

-- 레거시 망토(sub -> cloak) 이관: 미장착 행 우선 갱신 후 장착 행은 동일 캐릭터 cloak 충돌 방지
update public.character_items
   set equip_slot = 'cloak',
       updated_at = now()
 where item_id in ('ar_cloak_1', 'ar_mcloak_1', 'cloak_ward')
   and equip_slot = 'sub'
   and equipped = false;

update public.character_items ci
   set equip_slot = 'cloak',
       updated_at = now()
 where ci.item_id in ('ar_cloak_1', 'ar_mcloak_1', 'cloak_ward')
   and ci.equip_slot = 'sub'
   and ci.equipped = true
   and not exists (
     select 1
       from public.character_items other
      where other.character_id = ci.character_id
        and other.equipped = true
        and other.equip_slot = 'cloak'
        and other.id <> ci.id
   );

-- 레거시 부츠(sub -> boots) 이관: 미장착 행 우선 갱신 후 장착 행은 동일 캐릭터 boots 충돌 방지
update public.character_items
   set equip_slot = 'boots',
       updated_at = now()
 where item_id = 'ar_boots_1'
   and equip_slot = 'sub'
   and equipped = false;

update public.character_items ci
   set equip_slot = 'boots',
       updated_at = now()
 where ci.item_id = 'ar_boots_1'
   and ci.equip_slot = 'sub'
   and ci.equipped = true
   and not exists (
     select 1
       from public.character_items other
      where other.character_id = ci.character_id
        and other.equipped = true
        and other.equip_slot = 'boots'
        and other.id <> ci.id
   );

-- 결의단 공용 창고 보관 중인 레거시 망토·부츠 equip_slot 정합화
update public.guild_warehouse_items
   set equip_slot = 'cloak'
 where item_id in ('ar_cloak_1', 'ar_mcloak_1', 'cloak_ward')
   and equip_slot = 'sub';

update public.guild_warehouse_items
   set equip_slot = 'boots'
 where item_id = 'ar_boots_1'
   and equip_slot = 'sub';

-- ----------------------------------------------------------------------------
-- 1) api_health: Phase C13 스키마 버전 및 10-슬롯·상점 44종 메타 노출 (C1~C12 100% 보존)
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
    'schema_version', '20261230180000_phase_c13_10slot_equipment_paperdoll',
    'max_players', 20,
    'active_session_ttl_sec', 90,
    'heartbeat_interval_sec', 25,
    'map_count', 12,
    'equip_slot_count', 10,
    'shop_max_bulk_qty', 999,
    'shop_catalog_count', 44,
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
-- 2) calc_character_combat_stats: 기존 53종 + Phase C13 10-슬롯 장비 12종(총 65종) 스탯 동기화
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
      -- 무기 (25종)
      when 'wp_knight_1'           then v_tpl_atk := 20; v_tpl_def := 1;  v_tpl_hp := 30;  v_is_weapon := true;
      when 'wp_elf_1'              then v_tpl_atk := 15; v_tpl_def := 0;  v_tpl_hp := 0;   v_is_weapon := true;
      when 'wp_wiz_1'              then v_tpl_atk := 19; v_tpl_def := 0;  v_tpl_hp := 0;   v_is_weapon := true;
      when 'wp_dark_1'             then v_tpl_atk := 8;  v_tpl_def := 0;  v_tpl_hp := 0;   v_is_weapon := true;
      when 'wp_knight_2'           then v_tpl_atk := 43; v_tpl_def := 2;  v_tpl_hp := 70;  v_is_weapon := true;
      when 'wp_elf_2'              then v_tpl_atk := 30; v_tpl_def := 0;  v_tpl_hp := 0;   v_is_weapon := true;
      when 'wp_wiz_2'              then v_tpl_atk := 42; v_tpl_def := 1;  v_tpl_hp := 0;   v_is_weapon := true;
      when 'wp_dark_2'             then v_tpl_atk := 18; v_tpl_def := 0;  v_tpl_hp := 0;   v_is_weapon := true;
      when 'craft_sword_ashforged' then v_tpl_atk := 68; v_tpl_def := 3;  v_tpl_hp := 105; v_is_weapon := true;
      when 'craft_bow_ironwood'    then v_tpl_atk := 49; v_tpl_def := 1;  v_tpl_hp := 0;   v_is_weapon := true;
      when 'craft_staff_ashbone'   then v_tpl_atk := 64; v_tpl_def := 2;  v_tpl_hp := 45;  v_is_weapon := true;
      when 'craft_dual_fangblade'  then v_tpl_atk := 30; v_tpl_def := 1;  v_tpl_hp := 35;  v_is_weapon := true;
      when 'bonecarved_greatsword' then v_tpl_atk := 77; v_tpl_def := 3;  v_tpl_hp := 115; v_is_weapon := true;
      when 'bonecarved_longbow'    then v_tpl_atk := 56; v_tpl_def := 1;  v_tpl_hp := 0;   v_is_weapon := true;
      when 'wraithbone_staff'      then v_tpl_atk := 73; v_tpl_def := 2;  v_tpl_hp := 55;  v_is_weapon := true;
      when 'shadowbone_twinblade'  then v_tpl_atk := 34; v_tpl_def := 1;  v_tpl_hp := 15;  v_is_weapon := true;
      when 'sword_oath'            then v_tpl_atk := 79; v_tpl_def := 4;  v_tpl_hp := 130; v_is_weapon := true;
      when 'wp_elf_3'              then v_tpl_atk := 57; v_tpl_def := 2;  v_tpl_hp := 0;   v_is_weapon := true;
      when 'wp_wiz_3'              then v_tpl_atk := 75; v_tpl_def := 2;  v_tpl_hp := 65;  v_is_weapon := true;
      when 'dual_obsidian'         then v_tpl_atk := 36; v_tpl_def := 1;  v_tpl_hp := 0;   v_is_weapon := true;
      when 'sword_judgment'        then v_tpl_atk := 96; v_tpl_def := 6;  v_tpl_hp := 195; v_is_weapon := true;
      when 'sword_hellfire'        then v_tpl_atk := 85; v_tpl_def := 4;  v_tpl_hp := 145; v_is_weapon := true;
      when 'bow_abyss'             then v_tpl_atk := 80; v_tpl_def := 3;  v_tpl_hp := 120; v_is_weapon := true;
      when 'staff_ember'           then v_tpl_atk := 92; v_tpl_def := 4;  v_tpl_hp := 110; v_is_weapon := true;
      when 'dual_thunder'          then v_tpl_atk := 58; v_tpl_def := 3;  v_tpl_hp := 125; v_is_weapon := true;
      -- 투구 (9종)
      when 'ar_helm_1'             then v_tpl_atk := 0;  v_tpl_def := 3;  v_tpl_hp := 18;  v_is_weapon := false;
      when 'ar_elfcap_1'           then v_tpl_atk := 0;  v_tpl_def := 2;  v_tpl_hp := 12;  v_is_weapon := false;
      when 'ar_hood_1'             then v_tpl_atk := 1;  v_tpl_def := 2;  v_tpl_hp := 0;   v_is_weapon := false;
      when 'ar_mask_1'             then v_tpl_atk := 1;  v_tpl_def := 2;  v_tpl_hp := 0;   v_is_weapon := false;
      when 'helm_warden'           then v_tpl_atk := 2;  v_tpl_def := 8;  v_tpl_hp := 55;  v_is_weapon := false;
      when 'craft_helm_ashguard'   then v_tpl_atk := 3;  v_tpl_def := 13; v_tpl_hp := 95;  v_is_weapon := false;
      when 'ancient_skull_helm'    then v_tpl_atk := 4;  v_tpl_def := 16; v_tpl_hp := 115; v_is_weapon := false;
      when 'helm_tomblord'         then v_tpl_atk := 8;  v_tpl_def := 19; v_tpl_hp := 160; v_is_weapon := false;
      when 'wyrmscale_crest_helm'  then v_tpl_atk := 9;  v_tpl_def := 24; v_tpl_hp := 210; v_is_weapon := false;
      -- 갑옷 (10종)
      when 'ar_chain_1'            then v_tpl_atk := 0;  v_tpl_def := 6;  v_tpl_hp := 35;  v_is_weapon := false;
      when 'ar_tunic_1'            then v_tpl_atk := 0;  v_tpl_def := 4;  v_tpl_hp := 24;  v_is_weapon := false;
      when 'ar_robe_1'             then v_tpl_atk := 1;  v_tpl_def := 3;  v_tpl_hp := 0;   v_is_weapon := false;
      when 'ar_leather_1'          then v_tpl_atk := 1;  v_tpl_def := 4;  v_tpl_hp := 25;  v_is_weapon := false;
      when 'armor_warden'          then v_tpl_atk := 2;  v_tpl_def := 14; v_tpl_hp := 90;  v_is_weapon := false;
      when 'craft_armor_hellforged' then v_tpl_atk := 4; v_tpl_def := 22; v_tpl_hp := 145; v_is_weapon := false;
      when 'ar_armor_hero'         then v_tpl_atk := 5;  v_tpl_def := 25; v_tpl_hp := 170; v_is_weapon := false;
      when 'ancient_bone_armor'    then v_tpl_atk := 5;  v_tpl_def := 26; v_tpl_hp := 185; v_is_weapon := false;
      when 'armor_goldplate'       then v_tpl_atk := 9;  v_tpl_def := 38; v_tpl_hp := 290; v_is_weapon := false;
      when 'wyrmscale_plate_armor' then v_tpl_atk := 10; v_tpl_def := 44; v_tpl_hp := 350; v_is_weapon := false;
      -- 보조 방패·수호부 (5종)
      when 'ar_shield_1'           then v_tpl_atk := 0;  v_tpl_def := 5;  v_tpl_hp := 30;  v_is_weapon := false;
      when 'craft_sub_boneward'    then v_tpl_atk := 4;  v_tpl_def := 17; v_tpl_hp := 115; v_is_weapon := false;
      when 'craft_sub_ember_talisman' then v_tpl_atk := 5; v_tpl_def := 15; v_tpl_hp := 95; v_is_weapon := false;
      when 'ar_sub_hero'           then v_tpl_atk := 5;  v_tpl_def := 20; v_tpl_hp := 135; v_is_weapon := false;
      when 'archwyrm_heart_aegis'  then v_tpl_atk := 8;  v_tpl_def := 26; v_tpl_hp := 190; v_is_weapon := false;
      -- 망토 (4종: 기존 3종 + 신규 1종)
      when 'ar_cloak_1'            then v_tpl_atk := 0;  v_tpl_def := 3;  v_tpl_hp := 22;  v_is_weapon := false;
      when 'ar_mcloak_1'           then v_tpl_atk := 1;  v_tpl_def := 3;  v_tpl_hp := 0;   v_is_weapon := false;
      when 'cloak_ward'            then v_tpl_atk := 2;  v_tpl_def := 10; v_tpl_hp := 70;  v_is_weapon := false;
      when 'cloak_abyss_veil'      then v_tpl_atk := 3;  v_tpl_def := 14; v_tpl_hp := 95;  v_is_weapon := false;
      -- 장갑 (3종)
      when 'ar_gloves_1'           then v_tpl_atk := 1;  v_tpl_def := 2;  v_tpl_hp := 15;  v_is_weapon := false;
      when 'gloves_warden'         then v_tpl_atk := 3;  v_tpl_def := 7;  v_tpl_hp := 50;  v_is_weapon := false;
      when 'gloves_wyrm_grip'      then v_tpl_atk := 6;  v_tpl_def := 13; v_tpl_hp := 95;  v_is_weapon := false;
      -- 부츠 (3종: 기존 1종 + 신규 2종)
      when 'ar_boots_1'            then v_tpl_atk := 1;  v_tpl_def := 3;  v_tpl_hp := 0;   v_is_weapon := false;
      when 'boots_warden'          then v_tpl_atk := 2;  v_tpl_def := 7;  v_tpl_hp := 48;  v_is_weapon := false;
      when 'boots_ash_strider'     then v_tpl_atk := 4;  v_tpl_def := 12; v_tpl_hp := 90;  v_is_weapon := false;
      -- 반지 (3종)
      when 'ring_iron_oath'        then v_tpl_atk := 2;  v_tpl_def := 2;  v_tpl_hp := 25;  v_is_weapon := false;
      when 'ring_ember_ruby'       then v_tpl_atk := 4;  v_tpl_def := 4;  v_tpl_hp := 55;  v_is_weapon := false;
      when 'ring_abyss_seal'       then v_tpl_atk := 7;  v_tpl_def := 7;  v_tpl_hp := 95;  v_is_weapon := false;
      -- 목걸이 (3종)
      when 'neck_whisper_charm'    then v_tpl_atk := 1;  v_tpl_def := 3;  v_tpl_hp := 35;  v_is_weapon := false;
      when 'neck_warden_pendant'   then v_tpl_atk := 3;  v_tpl_def := 6;  v_tpl_hp := 85;  v_is_weapon := false;
      when 'neck_archwyrm_fang'    then v_tpl_atk := 8;  v_tpl_def := 11; v_tpl_hp := 155; v_is_weapon := false;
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
-- 3) api_shop_buy: 상점 카탈로그 44종(소모품 18 + 장비 26) 동기화
--    - 망토(cloak)·부츠(boots)·장갑(gloves)·반지(ring)·목걸이(necklace) 10-슬롯 반영
--    - C5 혼돈 할증(120%/135%) 및 C7 수호 결의단 5% 감면(95%) 100% 보존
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
  v_max_total_rows integer := 150;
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

  -- 서버 권위 상점 카탈로그 조회 (data/items.json SHOP_CATALOG 44종 1:1 동기화)
  select sc.unit_price, sc.stackable, sc.equip_slot
    into v_base_unit_price, v_stackable, v_equip_slot
    from (
      values
        -- 중첩 가능 소모품 (18종)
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
        -- 비중첩 장비 (26종: 무기 8, 투구 2, 갑옷 5, 보조 1, 망토 2, 장갑 2, 부츠 2, 반지 2, 목걸이 2)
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
        ('cloak_ward',            3400::bigint,  false, 'cloak'::text),
        ('ar_gloves_1',           480::bigint,   false, 'gloves'::text),
        ('gloves_warden',         3200::bigint,  false, 'gloves'::text),
        ('ar_boots_1',            500::bigint,   false, 'boots'::text),
        ('boots_warden',          3100::bigint,  false, 'boots'::text),
        ('ring_iron_oath',        620::bigint,   false, 'ring'::text),
        ('ring_ember_ruby',       3800::bigint,  false, 'ring'::text),
        ('neck_whisper_charm',    680::bigint,   false, 'necklace'::text),
        ('neck_warden_pendant',   4200::bigint,  false, 'necklace'::text)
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

  -- 교착 방지 잠금 순서 준수: characters -> alignments -> character_items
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

  -- 현재 유효한 성소 수호 결의단 소속 여부 확인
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

  -- 혼돈/심연의 혼돈 할증 우선 적용, 비혼돈 수호 결의단 소속 시 5% 감면(9500 bps)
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
       and coalesce(ci.bag_slot, 0) between 0 and 49
       and ci.item_id = v_item_id
     order by ci.bag_slot asc nulls last, ci.id asc
     limit 1;

    if v_existing_stack_id is not null then
      update public.character_items
         set qty = qty + p_qty,
             updated_at = v_now
       where id = v_existing_stack_id
       returning id, bag_slot, qty
         into v_item_row_id, v_assigned_slot, v_new_qty;

      delete from public.character_items ci
       where ci.character_id = v_char.id
         and ci.equipped = false
         and ci.equip_slot is null
         and ci.enhance = 0
         and ci.bound = false
         and coalesce(ci.bag_slot, 0) between 0 and 49
         and ci.item_id = v_item_id
         and ci.id <> v_existing_stack_id;

      if v_existing_item_qty + p_qty <> v_new_qty then
        update public.character_items
           set qty = v_existing_item_qty + p_qty,
               updated_at = v_now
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
-- 4) api_save_progress: Phase C13 10-슬롯 equip_slot 검증 + 신규 장비 요구 레벨 검증
--    (C1~C12 모든 규칙: bound_abyss_crystal, unlocked_skills, unlocked_companions,
--     active_tempo_buffs, 12개 정규 맵, 성소 수호 결의단 +3% HP 100% 보존)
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
       and g.sanctuary_holder_until > now()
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

  -- 화이트리스트 외 키(unlocked_skills, unlocked_companions, power_score 등)는 전부 무시하고 rejected에 기록
  for v_key in select jsonb_object_keys(p_patch)
  loop
    if v_key not in (
      'level', 'exp', 'cur', 'warehouse_cur',
      'last_map', 'zone_id', 'last_x', 'last_y', 'stat_points',
      'hp', 'max_hp', 'alignment', 'items', 'client_prefs',
      'active_companion_id', 'active_tempo_buffs'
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

  -- items 검증 및 원자적 교체 (10-슬롯 equip_slot 검증 + 신규 장비 요구 레벨 검증 포함)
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
             and (v_item_equipped or v_item_equip_slot is not null or v_item_enhance <> 0) then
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

            -- 장착 중인 장비는 반드시 10개 활성 슬롯 중 하나여야 하며('ring' 불가), 중복 불가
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

  -- unlocked_skills 및 unlocked_companions 컬럼은 절대 덮어쓰지 않고 서버 권위를 그대로 보존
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
         updated_at = now()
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
      'active_tempo_buffs', v_new_active_tempo_buffs
    )
  );
end;
$$;

-- ----------------------------------------------------------------------------
-- 5) 함수 실행 권한 명시적 회수 및 부여 + PostgREST 스키마 캐시 리로드
-- ----------------------------------------------------------------------------
revoke all on function public.api_health() from public;
revoke all on function public.api_shop_buy(text, text, integer) from public;
revoke all on function public.api_save_progress(text, jsonb) from public;
revoke all on function public.calc_character_combat_stats(uuid) from public, anon, authenticated;

grant execute on function public.api_health() to anon, authenticated;
grant execute on function public.api_shop_buy(text, text, integer) to anon, authenticated;
grant execute on function public.api_save_progress(text, jsonb) to anon, authenticated;

notify pgrst, 'reload schema';
