-- ============================================================================
-- 20270101203000_phase_c27_affix_purify_recovery_holy_water_remove.sql
-- Phase C27: 감정 접두 옵션 개편(비전의->정화의, 생명의->회복의) & 정화의 성수(holy_water) 제거 동기화
--   1) 신규 테이블 생성 0건 (코어 16 / 물리 19 테이블 상한 엄수), 신규 RPC 추가 0건.
--   2) 기존 캐릭터 가방(character_items) 내 정화의 성수(holy_water) 보유분 상점 원가(260 뎅/개) 100% 멱등 환급 후 정리,
--      결의단 공용 창고(guild_warehouse_items) 내 잔존 holy_water 행 멱등 정리.
--   3) calc_character_combat_stats: 착용 장비 감정 접두 개편 반영
--      - arcane('정화의': 언데드 추가 타격치 +10%) -> 기본 ATK +1 제거
--      - vital('회복의': 초당 MP 회복 +3)          -> 기본 최대 HP +45 제거
--   4) api_shop_buy: 정화의 성수(holy_water) 상점 판매 제거 -> 총 31종(소모품 13 + 장비 18) 동기화.
--   5) api_imprint_sanctuary: 성소 각인 승리 보급품 패키지에서 holy_water 제외(비귀속 3종 보급 유지).
--   6) api_market_buy: 위탁 정산 우편의 감정 접두 한글 표기를 '회복의 ' / '정화의 '로 동기화.
--   7) api_health: Phase C27 스키마 버전, shop_catalog_count = 31, holy_water_removed = true 메타 갱신.
--
-- [공유 Supabase 불가침 및 멱등성 선언]
-- - 타 앱 보호 테이블 8종은 조회·수정·삭제·권한 변경을 일절 수행하지 않는다.
-- - 모든 SECURITY DEFINER 함수는 SET search_path = public, extensions 를 명시한다.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1) 기존 보유 정화의 성수(holy_water) 상점 원가(260 뎅) 멱등 환급 및 잔존 행 정리
-- ----------------------------------------------------------------------------
do $$
begin
  if exists (
    select 1
      from information_schema.tables
     where table_schema = 'public'
       and table_name = 'character_items'
  ) then
    with removed_holy as (
      delete from public.character_items ci
       where ci.equipped = false
         and ci.equip_slot is null
         and ci.item_id = 'holy_water'
       returning ci.character_id, greatest(0, coalesce(ci.qty, 0))::bigint as qty
    ),
    refund_by_char as (
      select rh.character_id,
             (sum(rh.qty) * 260::bigint)::bigint as refund_cur
        from removed_holy rh
       group by rh.character_id
      having sum(rh.qty) > 0
    )
    update public.characters c
       set cur = c.cur + r.refund_cur,
           updated_at = now()
      from refund_by_char r
     where c.id = r.character_id;
  end if;

  if exists (
    select 1
      from information_schema.tables
     where table_schema = 'public'
       and table_name = 'guild_warehouse_items'
  ) then
    delete from public.guild_warehouse_items gwi
     where gwi.item_id = 'holy_water';
  end if;
end;
$$;

-- ----------------------------------------------------------------------------
-- 2) calc_character_combat_stats: 65종 장비 + 개편 감정 접두(정화의/회복의) + 컬렉션 영구 보너스 합산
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
  v_equip_collection jsonb := '[]'::jsonb;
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
  v_col_raw text;
  v_col_item_id text;
  v_col_tier text;
  v_col_role text;
  v_col_rarity text;
  v_col_valid_cnt integer := 0;
begin
  select
    c.class_id,
    greatest(1, least(60, coalesce(c.level::int, 1))),
    case
      when c.equip_collection is not null and jsonb_typeof(c.equip_collection) = 'array'
        then c.equip_collection
      else '[]'::jsonb
    end
    into v_class, v_lv, v_equip_collection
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
    select
      ci.item_id,
      ci.equip_slot,
      ci.affix_id,
      greatest(0, least(30, coalesce(ci.enhance::int, 0))) as enh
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
      -- 망토 (4종)
      when 'ar_cloak_1'            then v_tpl_atk := 0;  v_tpl_def := 3;  v_tpl_hp := 22;  v_is_weapon := false;
      when 'ar_mcloak_1'           then v_tpl_atk := 1;  v_tpl_def := 3;  v_tpl_hp := 0;   v_is_weapon := false;
      when 'cloak_ward'            then v_tpl_atk := 2;  v_tpl_def := 10; v_tpl_hp := 70;  v_is_weapon := false;
      when 'cloak_abyss_veil'      then v_tpl_atk := 3;  v_tpl_def := 14; v_tpl_hp := 95;  v_is_weapon := false;
      -- 장갑 (3종)
      when 'ar_gloves_1'           then v_tpl_atk := 1;  v_tpl_def := 2;  v_tpl_hp := 15;  v_is_weapon := false;
      when 'gloves_warden'         then v_tpl_atk := 3;  v_tpl_def := 7;  v_tpl_hp := 50;  v_is_weapon := false;
      when 'gloves_wyrm_grip'      then v_tpl_atk := 6;  v_tpl_def := 13; v_tpl_hp := 95;  v_is_weapon := false;
      -- 부츠 (3종)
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

    -- Phase C27: 드랍 장비 감정 접두 옵션(affix_id) ATK / DEF 합산 (arcane=정화의 언데드+10%, vital=회복의 MP회복+3)
    case coalesce(v_eq.affix_id, '')
      when 'fierce'  then v_atk := v_atk + 3;
      when 'sturdy'  then v_def := v_def + 3;
      when 'warding' then v_def := v_def + 1;
      else null;
    end case;
  end loop;

  -- Phase C20: 장비 수집 도감(컬렉션 영구 보너스) ATK / DEF / HP 합산
  if jsonb_array_length(v_equip_collection) > 0 then
    for v_col_raw in
      select distinct lower(trim(val))
        from jsonb_array_elements_text(v_equip_collection) as t(val)
       where position(':' in val) > 1
    loop
      v_col_item_id := split_part(v_col_raw, ':', 1);
      v_col_tier := split_part(v_col_raw, ':', 2);
      if v_col_tier not in ('base', 'master') then
        continue;
      end if;

      v_col_role := null;
      v_col_rarity := null;

      case v_col_item_id
        when 'sword_judgment', 'sword_hellfire', 'bow_abyss', 'staff_ember', 'dual_thunder' then
          v_col_role := 'weapon'; v_col_rarity := 'legend';
        when 'sword_oath', 'wp_elf_3', 'wp_wiz_3', 'dual_obsidian',
             'craft_sword_ashforged', 'craft_bow_ironwood', 'craft_staff_ashbone', 'craft_dual_fangblade',
             'bonecarved_greatsword', 'bonecarved_longbow', 'wraithbone_staff', 'shadowbone_twinblade' then
          v_col_role := 'weapon'; v_col_rarity := 'unique';
        when 'wp_knight_2', 'wp_elf_2', 'wp_wiz_2', 'wp_dark_2' then
          v_col_role := 'weapon'; v_col_rarity := 'rare';
        when 'wp_knight_1', 'wp_elf_1', 'wp_wiz_1', 'wp_dark_1' then
          v_col_role := 'weapon'; v_col_rarity := 'common';

        when 'helm_tomblord', 'armor_goldplate', 'wyrmscale_crest_helm', 'wyrmscale_plate_armor', 'archwyrm_heart_aegis' then
          v_col_role := 'armor_core'; v_col_rarity := 'legend';
        when 'ar_armor_hero', 'ar_sub_hero', 'craft_helm_ashguard', 'craft_armor_hellforged',
             'craft_sub_boneward', 'craft_sub_ember_talisman', 'ancient_skull_helm', 'ancient_bone_armor' then
          v_col_role := 'armor_core'; v_col_rarity := 'unique';
        when 'helm_warden', 'armor_warden' then
          v_col_role := 'armor_core'; v_col_rarity := 'rare';
        when 'ar_helm_1', 'ar_elfcap_1', 'ar_hood_1', 'ar_mask_1',
             'ar_chain_1', 'ar_tunic_1', 'ar_robe_1', 'ar_leather_1', 'ar_shield_1' then
          v_col_role := 'armor_core'; v_col_rarity := 'common';

        when 'cloak_abyss_veil', 'gloves_wyrm_grip', 'boots_ash_strider' then
          v_col_role := 'armor_aux'; v_col_rarity := 'unique';
        when 'cloak_ward', 'gloves_warden', 'boots_warden' then
          v_col_role := 'armor_aux'; v_col_rarity := 'rare';
        when 'ar_cloak_1', 'ar_mcloak_1', 'ar_boots_1', 'ar_gloves_1' then
          v_col_role := 'armor_aux'; v_col_rarity := 'common';

        when 'neck_archwyrm_fang' then
          v_col_role := 'accessory'; v_col_rarity := 'legend';
        when 'ring_abyss_seal' then
          v_col_role := 'accessory'; v_col_rarity := 'unique';
        when 'ring_ember_ruby', 'neck_warden_pendant' then
          v_col_role := 'accessory'; v_col_rarity := 'rare';
        when 'ring_iron_oath', 'neck_whisper_charm' then
          v_col_role := 'accessory'; v_col_rarity := 'common';
        else
          v_col_role := null;
      end case;

      if v_col_role is null then
        continue;
      end if;

      v_col_valid_cnt := v_col_valid_cnt + 1;

      if v_col_tier = 'base' then
        if v_col_role = 'weapon' then
          v_max_hp := v_max_hp + case v_col_rarity
            when 'legend' then 20 when 'unique' then 14 when 'rare' then 10 else 6 end;
        elsif v_col_role = 'accessory' then
          v_max_hp := v_max_hp + case v_col_rarity
            when 'legend' then 15 when 'unique' then 10 when 'rare' then 6 else 4 end;
        else
          v_max_hp := v_max_hp + case v_col_rarity
            when 'legend' then 22 when 'unique' then 16 when 'rare' then 12 else 8 end;
        end if;
      else
        if v_col_role = 'weapon' then
          v_atk := v_atk + case when v_col_rarity = 'legend' then 2 else 1 end;
        elsif v_col_role = 'armor_core' then
          v_def := v_def + case when v_col_rarity = 'legend' then 2 else 1 end;
          v_max_hp := v_max_hp + case
            when v_col_rarity = 'legend' then 15
            when v_col_rarity = 'unique' then 12
            else 0 end;
        elsif v_col_role = 'armor_aux' then
          if v_col_rarity in ('legend', 'unique') then
            v_def := v_def + 1;
            v_max_hp := v_max_hp + 20;
          else
            v_max_hp := v_max_hp + 15;
          end if;
        elsif v_col_role = 'accessory' then
          if v_col_rarity = 'legend' then
            v_atk := v_atk + 1;
            v_def := v_def + 1;
          end if;
        end if;
      end if;
    end loop;

    if v_col_valid_cnt >= 10 then
      v_max_hp := v_max_hp + 30;
    end if;
    if v_col_valid_cnt >= 25 then
      v_atk := v_atk + 2;
      v_def := v_def + 2;
    end if;
    if v_col_valid_cnt >= 45 then
      v_max_hp := v_max_hp + 60;
    end if;
    if v_col_valid_cnt >= 70 then
      v_atk := v_atk + 3;
      v_def := v_def + 3;
    end if;
    if v_col_valid_cnt >= 100 then
      v_atk := v_atk + 4;
      v_def := v_def + 4;
      v_max_hp := v_max_hp + 100;
    end if;
    if v_col_valid_cnt >= 130 then
      v_atk := v_atk + 5;
      v_def := v_def + 5;
      v_max_hp := v_max_hp + 150;
    end if;
  end if;

  return query select greatest(1, v_atk), greatest(0, v_def), greatest(1, v_max_hp);
end;
$$;

-- ----------------------------------------------------------------------------
-- 3) api_shop_buy: 상점 카탈로그 31종(소모품 13종 + 장비 18종) 동기화 (holy_water 제거)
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
        ('whisper_return_scroll', 150::bigint,   true,  null::text),
        ('random_leap_scroll',    115::bigint,   true,  null::text),
        ('weapon_scroll',         2600::bigint,  true,  null::text),
        ('armor_scroll',          2000::bigint,  true,  null::text),
        ('haste_potion',          320::bigint,   true,  null::text),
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
-- 4) api_imprint_sanctuary: 승리 결의단 공용 창고 보급품에서 holy_water 제거 (비귀속 3종 보급 유지)
-- ----------------------------------------------------------------------------
create or replace function public.api_imprint_sanctuary(
  p_session_token text,
  p_cycle_id text
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_token text := trim(coalesce(p_session_token, ''));
  v_cycle_id text := trim(coalesce(p_cycle_id, ''));
  v_token_hash text;
  v_now timestamptz := now();
  v_war record;
  v_caller public.characters%rowtype;
  v_char_zone text;
  v_pos_x numeric;
  v_pos_y numeric;
  v_altar_dist numeric;
  v_my_guild_id uuid := null;
  v_my_role text := null;
  v_my_guild public.guilds%rowtype;
  v_min_score constant bigint := 150;
  v_my_score bigint := 0;
  v_top_guild_id uuid := null;
  v_reward_granted boolean := false;
  v_reward_items jsonb := '[]'::jsonb;
  v_sup record;
  v_existing_wh_id uuid := null;
  v_wh_id uuid := null;
  v_notice_msg text;
begin
  if v_token = '' then
    return jsonb_build_object('ok', false, 'code', 'INVALID_SESSION', 'error', 'Invalid or expired session token');
  end if;

  if v_cycle_id = '' or v_cycle_id !~ '^sw_-?[0-9]+$' then
    return jsonb_build_object('ok', false, 'code', 'INVALID_CYCLE_ID', 'error', 'Invalid sanctuary war cycle id');
  end if;

  v_token_hash := encode(extensions.digest(convert_to(v_token, 'UTF8'), 'sha256'), 'hex');

  select c.*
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

  select * into v_war from public.get_sanctuary_war_state(v_now);

  if not coalesce(v_war.can_imprint, false) then
    return jsonb_build_object(
      'ok', false,
      'code', 'WAR_NOT_OPEN',
      'server_cycle_id', v_war.cycle_id,
      'phase_id', v_war.phase_id,
      'error', '성소 각인전 진행 또는 정산 시간에만 성물을 각인할 수 있습니다.'
    );
  end if;

  if v_war.cycle_id <> v_cycle_id then
    return jsonb_build_object(
      'ok', false,
      'code', 'CYCLE_MISMATCH',
      'server_cycle_id', v_war.cycle_id,
      'requested_cycle_id', v_cycle_id,
      'error', '각인전 회차 정보가 서버 시각과 일치하지 않습니다.'
    );
  end if;

  perform 1
    from public.guilds g
   where g.room_code = v_caller.room_code
     and g.status = 'active'
   order by g.id asc
     for update;

  select gm.guild_id, gm.role
    into v_my_guild_id, v_my_role
    from public.guild_members gm
    join public.guilds g on g.id = gm.guild_id
   where gm.character_id = v_caller.id
     and gm.status = 'joined'
     and g.status = 'active'
   limit 1;

  if v_my_guild_id is null then
    return jsonb_build_object('ok', false, 'code', 'NOT_IN_GUILD', 'error', '소속된 결의단이 없습니다.');
  end if;

  if coalesce(v_my_role, '') not in ('leader', 'officer') then
    return jsonb_build_object(
      'ok', false,
      'status_code', 403,
      'code', 'FORBIDDEN_INSUFFICIENT_ROLE',
      'error', '결의단장 또는 간부만 각인의 제단에 성물을 각인할 수 있습니다.'
    );
  end if;

  select * into v_my_guild from public.guilds g where g.id = v_my_guild_id;

  v_char_zone := lower(coalesce(nullif(btrim(v_caller.zone_id), ''), nullif(btrim(v_caller.last_map), ''), ''));
  if v_char_zone <> 'sanctuary_citadel' then
    return jsonb_build_object(
      'ok', false,
      'code', 'NOT_ON_ALTAR',
      'error', '결의의 성소 중앙 [각인의 제단] 위에서만 성소를 각인할 수 있습니다.'
    );
  end if;

  if v_caller.client_prefs is not null
     and jsonb_typeof(v_caller.client_prefs -> 'x') = 'number'
     and jsonb_typeof(v_caller.client_prefs -> 'y') = 'number' then
    v_pos_x := (v_caller.client_prefs ->> 'x')::numeric;
    v_pos_y := (v_caller.client_prefs ->> 'y')::numeric;
    v_altar_dist := sqrt(power(v_pos_x - 19.0, 2) + power(v_pos_y - 19.0, 2));
    if v_altar_dist > 3.65 then
      return jsonb_build_object(
        'ok', false,
        'code', 'NOT_ON_ALTAR',
        'distance', round(v_altar_dist, 2),
        'error', '각인의 제단 반경(3.5타일) 안으로 이동한 뒤 다시 시도해주세요.'
      );
    end if;
  else
    v_pos_x := coalesce(v_caller.last_x, 0)::numeric;
    v_pos_y := coalesce(v_caller.last_y, 0)::numeric;
    v_altar_dist := sqrt(power(v_pos_x - 19.0, 2) + power(v_pos_y - 19.0, 2));
    if v_altar_dist > 4.25 then
      return jsonb_build_object(
        'ok', false,
        'code', 'NOT_ON_ALTAR',
        'distance', round(v_altar_dist, 2),
        'error', '각인의 제단 반경(3.5타일) 안으로 이동한 뒤 다시 시도해주세요.'
      );
    end if;
  end if;

  if v_my_guild.sanctuary_reward_cycle = v_cycle_id
     and v_my_guild.sanctuary_holder_until is not null
     and v_my_guild.sanctuary_holder_until > v_now then
    return jsonb_build_object(
      'ok', false,
      'code', 'ALREADY_IMPRINTED_CYCLE',
      'cycle_id', v_cycle_id,
      'holder_until', v_my_guild.sanctuary_holder_until,
      'error', '이번 회차 성소 각인이 이미 확정되었습니다.'
    );
  end if;

  v_my_score := case
    when v_my_guild.sanctuary_cycle_id = v_cycle_id then greatest(0::bigint, coalesce(v_my_guild.sanctuary_score, 0))
    else 0::bigint
  end;

  if v_my_score < v_min_score then
    return jsonb_build_object(
      'ok', false,
      'code', 'INSUFFICIENT_SCORE',
      'guild_score', v_my_score,
      'required_score', v_min_score,
      'error', '최소 요구 각인 점수(150점)를 달성해야 성소를 각인할 수 있습니다.'
    );
  end if;

  select g.id
    into v_top_guild_id
    from public.guilds g
   where g.room_code = v_caller.room_code
     and g.status = 'active'
     and g.sanctuary_cycle_id = v_cycle_id
     and g.sanctuary_score >= v_min_score
   order by g.sanctuary_score desc, g.updated_at asc, g.id asc
   limit 1;

  if v_top_guild_id is distinct from v_my_guild.id then
    return jsonb_build_object(
      'ok', false,
      'code', 'NOT_TOP_GUILD',
      'guild_score', v_my_score,
      'top_guild_id', v_top_guild_id,
      'error', '현재 회차 각인 점수 1위 결의단만 성소를 각인할 수 있습니다.'
    );
  end if;

  update public.guilds
     set sanctuary_holder_until = null,
         updated_at = v_now
   where room_code = v_caller.room_code
     and id <> v_my_guild.id
     and sanctuary_holder_until is not null;

  if v_my_guild.sanctuary_reward_cycle is distinct from v_cycle_id then
    perform 1
      from public.guild_warehouse_items gwi
     where gwi.guild_id = v_my_guild.id
     order by gwi.id asc
       for update;

    for v_sup in
      select *
        from (
          values
            ('blessed_scroll'::text,        2::integer),
            ('soul_bond_stone'::text,      10::integer),
            ('whisper_return_scroll'::text, 10::integer)
        ) as pkg(item_id, qty)
    loop
      v_existing_wh_id := null;
      select gwi.id
        into v_existing_wh_id
        from public.guild_warehouse_items gwi
       where gwi.guild_id = v_my_guild.id
         and gwi.item_id = v_sup.item_id
         and gwi.enhance = 0
         and gwi.equip_slot is null
         and gwi.bound = false
         and not coalesce((gwi.meta ->> 'is_equipment')::boolean, false)
       order by gwi.created_at asc, gwi.id asc
       limit 1;

      if v_existing_wh_id is not null then
        update public.guild_warehouse_items
           set qty = least(9999, qty + v_sup.qty),
               deposited_by = v_caller.id,
               updated_at = v_now
         where id = v_existing_wh_id
         returning id into v_wh_id;
      else
        insert into public.guild_warehouse_items (
          guild_id,
          item_id,
          qty,
          enhance,
          equip_slot,
          durability,
          bound,
          deposited_by,
          meta,
          created_at,
          updated_at
        )
        values (
          v_my_guild.id,
          v_sup.item_id,
          v_sup.qty,
          0,
          null,
          100,
          false,
          v_caller.id,
          jsonb_build_object(
            'is_equipment', false,
            'source', 'sanctuary_war',
            'cycle_id', v_cycle_id
          ),
          v_now,
          v_now
        )
        returning id into v_wh_id;
      end if;

      v_reward_items := v_reward_items || jsonb_build_array(
        jsonb_build_object(
          'warehouse_item_id', v_wh_id,
          'item_id', v_sup.item_id,
          'qty', v_sup.qty,
          'bound', false
        )
      );
    end loop;

    v_reward_granted := true;
  end if;

  update public.guilds
     set sanctuary_holder_until = v_war.holder_until_at,
         sanctuary_reward_cycle = case
           when v_reward_granted then v_cycle_id
           else coalesce(sanctuary_reward_cycle, v_cycle_id)
         end,
         updated_at = v_now
   where id = v_my_guild.id;

  v_notice_msg := left(
    '★ [' || v_my_guild.name || '] 결의단이 결의의 성소를 각인해 성소 수호 결의단에 등극했습니다!',
    60
  );

  insert into public.notices (room_code, character_id, name_snapshot, tone, message)
  values (v_caller.room_code, v_caller.id, v_caller.name, 'gold', v_notice_msg);

  insert into public.audit_log (rpc_name, actor_character_id, payload, ok)
  values (
    'api_imprint_sanctuary',
    v_caller.id,
    jsonb_build_object(
      'guild_id', v_my_guild.id,
      'guild_name', v_my_guild.name,
      'role', v_my_role,
      'cycle_id', v_cycle_id,
      'guild_score', v_my_score,
      'holder_until', v_war.holder_until_at,
      'reward_granted', v_reward_granted,
      'reward_items', v_reward_items,
      'notice_message', v_notice_msg
    ),
    true
  );

  return jsonb_build_object(
    'ok', true,
    'guild_id', v_my_guild.id,
    'guild_name', v_my_guild.name,
    'cycle_id', v_cycle_id,
    'guild_score', v_my_score,
    'holder_until', v_war.holder_until_at,
    'reward_granted', v_reward_granted,
    'reward_items', v_reward_items,
    'notice_message', v_notice_msg
  );
end;
$$;

-- ----------------------------------------------------------------------------
-- 5) api_market_buy: 위탁 정산 우편의 감정 접두 표기 동기화 ('회복의 ' / '정화의 ')
-- ----------------------------------------------------------------------------
create or replace function public.api_market_buy(
  p_session_token text,
  p_listing_id uuid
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
  v_buyer_id uuid;
  v_buyer public.characters%rowtype;
  v_trade public.trades%rowtype;
  v_ti public.trade_items%rowtype;
  v_seller_name text := '모험가';
  v_is_equip boolean := false;
  v_clean_affix text := null;
  v_total_rows integer := 0;
  v_existing_stack record;
  v_has_stack boolean := false;
  v_next_slot smallint := null;
  v_new_buyer_cur bigint := 0;
  v_net_proceeds bigint := 0;
  v_affix_prefix text := '';
  v_item_display text := '';
  v_mail_title text := '';
  v_mail_body text := '';
  v_mail_id uuid;
  v_items jsonb := '[]'::jsonb;
  v_warehouse jsonb := '[]'::jsonb;
begin
  if v_token = '' then
    return jsonb_build_object('ok', false, 'code', 'INVALID_SESSION', 'error', '세션이 만료되었거나 유효하지 않습니다.');
  end if;

  if p_listing_id is null then
    return jsonb_build_object('ok', false, 'code', 'INVALID_LISTING', 'error', '유효하지 않은 매물 번호입니다.');
  end if;

  v_token_hash := encode(extensions.digest(convert_to(v_token, 'UTF8'), 'sha256'), 'hex');

  select s.character_id
    into v_buyer_id
    from public.sessions s
   where s.token_hash = v_token_hash
     and s.expires_at > v_now
   limit 1;

  if v_buyer_id is null then
    return jsonb_build_object('ok', false, 'code', 'INVALID_SESSION', 'error', '세션이 만료되었거나 유효하지 않습니다.');
  end if;

  select *
    into v_trade
    from public.trades t
   where t.id = p_listing_id
     and t.trade_kind = 'market'
     for update;

  if not found then
    return jsonb_build_object('ok', false, 'code', 'LISTING_NOT_FOUND', 'error', '해당 위탁 매물을 찾을 수 없습니다.');
  end if;

  if v_trade.status <> 'listed' then
    return jsonb_build_object('ok', false, 'code', 'LISTING_NOT_AVAILABLE', 'error', '이미 판매 완료되었거나 회수된 매물입니다.');
  end if;

  if v_trade.expires_at is not null and v_trade.expires_at <= v_now then
    return jsonb_build_object('ok', false, 'code', 'LISTING_EXPIRED', 'error', '위탁 게시 기한이 만료된 매물입니다.');
  end if;

  if v_trade.a_character_id = v_buyer_id then
    return jsonb_build_object(
      'ok', false,
      'code', 'SELF_PURCHASE_NOT_ALLOWED',
      'error', '본인이 등록한 매물은 구매할 수 없습니다. [내 위탁 관리]에서 회수하세요.'
    );
  end if;

  select *
    into v_ti
    from public.trade_items ti
   where ti.trade_id = v_trade.id
   order by ti.id asc
   limit 1;

  if not found or v_ti.item_id is null then
    return jsonb_build_object('ok', false, 'code', 'LISTING_CORRUPTED', 'error', '위탁 물품 정보를 확인할 수 없습니다.');
  end if;

  select *
    into v_buyer
    from public.characters c
   where c.id = v_buyer_id
     and c.deleted_at is null
     for update;

  if not found then
    return jsonb_build_object('ok', false, 'code', 'INVALID_SESSION', 'error', '캐릭터 정보를 찾을 수 없습니다.');
  end if;

  if v_buyer.room_code <> v_trade.room_code then
    return jsonb_build_object('ok', false, 'code', 'ROOM_MISMATCH', 'error', '동일 월드 성채의 매물만 구매할 수 있습니다.');
  end if;

  if v_buyer.cur < v_trade.ask_price then
    return jsonb_build_object(
      'ok', false,
      'code', 'INSUFFICIENT_CRONIA',
      'required_cur', v_trade.ask_price,
      'current_cur', v_buyer.cur,
      'error', '보유 뎅이 부족합니다.'
    );
  end if;

  perform 1
    from public.character_items ci
   where ci.character_id = v_buyer.id
   order by ci.id asc
     for update;

  select count(*)::int
    into v_total_rows
    from public.character_items ci
   where ci.character_id = v_buyer.id;

  v_clean_affix := nullif(lower(trim(coalesce(v_ti.affix_id, ''))), '');
  if v_clean_affix is not null and v_clean_affix not in (
       'keen', 'fierce', 'sturdy', 'vital', 'arcane', 'vampiric', 'avarice', 'warding'
     ) then
    v_clean_affix := null;
  end if;

  v_is_equip := (
    v_ti.equip_slot is not null
    or v_ti.enhance > 0
    or v_clean_affix is not null
  );

  if v_is_equip then
    if v_total_rows >= 220 then
      return jsonb_build_object('ok', false, 'code', 'BUYER_BAG_FULL', 'error', '보유 아이템 총량 상한(220칸)에 도달했습니다.');
    end if;

    select s::smallint
      into v_next_slot
      from generate_series(50, 99) as s
     where not exists (
             select 1
               from public.character_items bci
              where bci.character_id = v_buyer.id
                and bci.equipped = false
                and bci.bag_slot = s::smallint
           )
     order by s asc
     limit 1;

    if v_next_slot is null then
      return jsonb_build_object('ok', false, 'code', 'BUYER_BAG_FULL', 'error', '장비 가방(50칸)이 가득 차 구매할 수 없습니다.');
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
      locked
    )
    values (
      v_buyer.id,
      v_ti.item_id,
      v_ti.enhance,
      1,
      v_next_slot,
      v_ti.equip_slot,
      false,
      v_ti.durability,
      false,
      v_clean_affix,
      false
    );
  else
    select bci.id, bci.qty
      into v_existing_stack
      from public.character_items bci
     where bci.character_id = v_buyer.id
       and bci.equipped = false
       and bci.equip_slot is null
       and bci.enhance = 0
       and bci.bound = false
       and bci.affix_id is null
       and coalesce(bci.bag_slot, 0) between 0 and 49
       and bci.item_id = v_ti.item_id
     order by bci.bag_slot asc nulls last, bci.id asc
     limit 1;
    v_has_stack := found;

    if v_has_stack then
      if v_existing_stack.qty + v_ti.qty > 9999 then
        return jsonb_build_object('ok', false, 'code', 'STACK_CAP_EXCEEDED', 'error', '해당 아이템 최대 중첩 수량(9,999개)을 초과합니다.');
      end if;

      update public.character_items
         set qty = qty + v_ti.qty
       where id = v_existing_stack.id;
    else
      if v_total_rows >= 220 then
        return jsonb_build_object('ok', false, 'code', 'BUYER_BAG_FULL', 'error', '보유 아이템 총량 상한(220칸)에 도달했습니다.');
      end if;

      select s::smallint
        into v_next_slot
        from generate_series(0, 49) as s
       where not exists (
               select 1
                 from public.character_items bci
                where bci.character_id = v_buyer.id
                  and bci.equipped = false
                  and bci.bag_slot = s::smallint
             )
       order by s asc
       limit 1;

      if v_next_slot is null then
        return jsonb_build_object('ok', false, 'code', 'BUYER_BAG_FULL', 'error', '소모품·재료 가방(50칸)이 가득 차 구매할 수 없습니다.');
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
        locked
      )
      values (
        v_buyer.id,
        v_ti.item_id,
        0,
        v_ti.qty,
        v_next_slot,
        null,
        false,
        v_ti.durability,
        false,
        null,
        false
      );
    end if;
  end if;

  v_new_buyer_cur := v_buyer.cur - v_trade.ask_price;
  update public.characters
     set cur = v_new_buyer_cur,
         updated_at = v_now
   where id = v_buyer.id;

  update public.trades
     set status = 'sold',
         buyer_character_id = v_buyer.id,
         b_character_id = v_buyer.id,
         partner_character_id = v_buyer.id,
         completed_at = v_now,
         closed_at = v_now,
         updated_at = v_now
   where id = v_trade.id;

  select coalesce(c.name, '모험가')
    into v_seller_name
    from public.characters c
   where c.id = v_trade.a_character_id;

  v_net_proceeds := greatest(0, v_trade.ask_price - v_trade.fee_cur);
  v_affix_prefix := case v_clean_affix
    when 'keen' then '예리한 '
    when 'fierce' then '맹공의 '
    when 'sturdy' then '견고한 '
    when 'vital' then '회복의 '
    when 'arcane' then '정화의 '
    when 'vampiric' then '흡혈의 '
    when 'avarice' then '탐욕의 '
    when 'warding' then '결계의 '
    else ''
  end;

  v_item_display := (
    case when v_ti.enhance > 0 then '+' || v_ti.enhance::text || ' ' else '' end
    || v_affix_prefix
    || coalesce(nullif(trim(v_trade.listing_title), ''), v_ti.item_id)
    || case when v_ti.qty > 1 then ' x' || v_ti.qty::text else '' end
  );

  v_mail_title := left('[위탁 정산] ' || v_item_display || ' 판매 대금', 80);
  v_mail_body := format(
    '속삭임 섬 위탁 거래소에 등록하신 [%s] 매물이 [%s] 영웅에게 즉시 판매되었습니다.%s판매가: %s 뎅 / 정산 수수료(소각): -%s 뎅 / 정산 지급액: %s 뎅',
    v_item_display,
    v_buyer.name,
    chr(10),
    v_trade.ask_price,
    v_trade.fee_cur,
    v_net_proceeds
  );

  insert into public.mails (
    room_code,
    from_character_id,
    sender_character_id,
    sender_name,
    to_character_id,
    recipient_character_id,
    recipient_name,
    subject,
    title,
    body,
    cur_amount,
    attached_cur,
    status,
    is_read,
    claimed_at,
    created_at,
    updated_at,
    expires_at
  )
  values (
    v_trade.room_code,
    null,
    null,
    '속삭임 섬 위탁 거래소',
    v_trade.a_character_id,
    v_trade.a_character_id,
    v_seller_name,
    v_mail_title,
    v_mail_title,
    v_mail_body,
    v_net_proceeds,
    v_net_proceeds,
    case when v_net_proceeds > 0 then 'unread' else 'claimed' end,
    false,
    case when v_net_proceeds > 0 then null else v_now end,
    v_now,
    v_now,
    v_now + interval '30 days'
  )
  returning id into v_mail_id;

  insert into public.audit_log (rpc_name, actor_character_id, payload, ok)
  values (
    'api_market_buy',
    v_buyer.id,
    jsonb_build_object(
      'listing_id', v_trade.id,
      'seller_id', v_trade.a_character_id,
      'item_id', v_ti.item_id,
      'qty', v_ti.qty,
      'enhance', v_ti.enhance,
      'affix_id', v_clean_affix,
      'paid_cur', v_trade.ask_price,
      'fee_burned', v_trade.fee_cur,
      'seller_net_proceeds', v_net_proceeds,
      'settlement_mail_id', v_mail_id,
      'buyer_cur_before', v_buyer.cur,
      'buyer_cur_after', v_new_buyer_cur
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
               'affix_id', ci.affix_id,
               'locked', coalesce(ci.locked, false)
             )
             order by ci.equipped desc, ci.bag_slot asc nulls first, ci.id asc
           ),
           '[]'::jsonb
         )
    into v_items
    from public.character_items ci
   where ci.character_id = v_buyer.id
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
               'affix_id', ci.affix_id,
               'locked', coalesce(ci.locked, false)
             )
             order by ci.bag_slot asc, ci.id asc
           ),
           '[]'::jsonb
         )
    into v_warehouse
    from public.character_items ci
   where ci.character_id = v_buyer.id
     and ci.equipped = false
     and coalesce(ci.bag_slot, -1) >= 100;

  return jsonb_build_object(
    'ok', true,
    'listing_id', v_trade.id,
    'seller_character_id', v_trade.a_character_id,
    'seller_name', v_seller_name,
    'settlement_mail_id', v_mail_id,
    'item_id', v_ti.item_id,
    'qty', v_ti.qty,
    'enhance', v_ti.enhance,
    'equip_slot', v_ti.equip_slot,
    'affix_id', v_clean_affix,
    'paid_cur', v_trade.ask_price,
    'fee_burned', v_trade.fee_cur,
    'seller_net_proceeds', v_net_proceeds,
    'cur', v_new_buyer_cur,
    'items', v_items,
    'warehouse', v_warehouse,
    'server_time', v_now
  );
end;
$$;

-- ----------------------------------------------------------------------------
-- 6) api_health: Phase C27 스키마 버전 및 shop_catalog_count = 31 / holy_water_removed 메타 노출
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
    'schema_version', '20270101203000_phase_c27_affix_purify_recovery_holy_water_remove',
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
    'equip_collection_enabled', true,
    'equip_collection_max_seals', 130,
    'consignment_market_enabled', true,
    'market_max_active_listings', 8,
    'market_base_fee_bps', 500,
    'market_sanctuary_fee_bps', 300,
    'pin_change_enabled', true,
    'proof_tower_enabled', true,
    'proof_tower_max_stage', 20,
    'max_save_items', 220,
    'map_count', 12,
    'equip_slot_count', 10,
    'equip_affixes_enabled', true,
    'equip_affix_count', 8
  ) || jsonb_build_object(
    'drop_codex_enabled', true,
    'shop_max_bulk_qty', 999,
    'shop_catalog_count', 31,
    'scroll_unification_enabled', true,
    'blessed_scroll_shop_removed', true,
    'holy_water_removed', true,
    'boss_kills_threshold', 500,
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
-- 7) 실행 권한 명시적 회수·부여 및 PostgREST 스키마 캐시 리로드
-- ----------------------------------------------------------------------------
revoke all on function public.calc_character_combat_stats(uuid) from public, anon, authenticated;
revoke all on function public.api_shop_buy(text, text, integer) from public;
revoke all on function public.api_imprint_sanctuary(text, text) from public;
revoke all on function public.api_market_buy(text, uuid) from public;
revoke all on function public.api_health() from public;

grant execute on function public.api_shop_buy(text, text, integer) to anon, authenticated;
grant execute on function public.api_imprint_sanctuary(text, text) to anon, authenticated;
grant execute on function public.api_market_buy(text, uuid) to anon, authenticated;
grant execute on function public.api_health() to anon, authenticated;

notify pgrst, 'reload schema';
