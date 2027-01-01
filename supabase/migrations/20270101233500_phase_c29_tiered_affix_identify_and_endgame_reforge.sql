-- ============================================================================
-- 20270101233500_phase_c29_tiered_affix_identify_and_endgame_reforge.sql
-- Phase C29: 접두 8종 × 5단계(1~5단계) 티어 단일화 감정 · 엔드 콘텐츠 감정 재연마(영웅 10만 / 전설 50만 뎅) 동기화
--   1) 중복 부옵션 전면 제거 및 5단계 티어 단일화 (신규 테이블·컬럼 0건):
--      접두어와 겹치던 구 1~4줄 부옵션 키를 제거하고, random_stats JSONB에는 오직
--      { "affix_tier": 1..5 } 단일 정수만 정규화 저장한다(HP/MP 신규 접두어 미추가, 기존 8종 유지).
--   2) 서버 권위 미감정 영웅·전설 감정(api_identify_equip):
--      [감정 주문서(identify_scroll, 100 뎅)] 1장 소모 시 100% 확률로 부위별 가중치 8종 접두 중 1종과
--      1~5단계(영웅 20/30/26/16/8%, 전설 10/20/32/24/14%) 수치를 즉시 확정 저장한다.
--   3) 엔드 콘텐츠 감정 재연마(api_reforge_equip_affix):
--      경제 시뮬레이션(Lv.60 순여유 자금 ~870만 뎅, 시간당 순수익 ~12.4~15.4만 뎅) 검증 결과에 맞춰
--      영웅 1회 100,000 뎅 / 전설 1회 500,000 뎅(일반 1,200 / 희귀 3,800 뎅 유지)으로 비용을 갱신하고,
--      기존 접두를 제외한 새 접두(8종 중 1종)와 1~5단계 티어를 동시에 추첨·확정한다.
--   4) calc_character_combat_stats 동기화:
--      착용 장비의 1~5단계 접두 수치(맹공의 +2/3/5/7/9, 견고한 +2/3/5/7/9, 결계의 방어 +1/1/2/2/3)를
--      클라이언트 equipAffixes.js 와 1:1 일치하도록 반영한다(기존 무티어 장비는 표준 2단계 호환).
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1) random_stats JSONB 정규화 함수: 구 다중 부옵션 키 제거 · { "affix_tier": 1..5 } 단일 허용
-- ----------------------------------------------------------------------------
create or replace function public.sanitize_equip_random_stats(
  p_raw jsonb,
  p_identified boolean default true
)
returns jsonb
language plpgsql
immutable
set search_path = public
as $$
declare
  v_tier integer;
begin
  if not coalesce(p_identified, true)
     or p_raw is null
     or jsonb_typeof(p_raw) <> 'object' then
    return '{}'::jsonb;
  end if;

  if p_raw ? 'affix_tier' and jsonb_typeof(p_raw->'affix_tier') = 'number' then
    v_tier := greatest(1, least(5, floor((p_raw->>'affix_tier')::numeric)::int));
    return jsonb_build_object('affix_tier', v_tier);
  elsif p_raw ? 'affixTier' and jsonb_typeof(p_raw->'affixTier') = 'number' then
    v_tier := greatest(1, least(5, floor((p_raw->>'affixTier')::numeric)::int));
    return jsonb_build_object('affix_tier', v_tier);
  end if;

  return '{}'::jsonb;
exception when others then
  return '{}'::jsonb;
end;
$$;

-- 기존 보관 테이블 내 구 부옵션 키 멱등 정규화
do $$
begin
  update public.character_items
     set random_stats = public.sanitize_equip_random_stats(random_stats, coalesce(identified, true))
   where random_stats is distinct from public.sanitize_equip_random_stats(random_stats, coalesce(identified, true));

  update public.guild_warehouse_items
     set random_stats = public.sanitize_equip_random_stats(random_stats, coalesce(identified, true))
   where random_stats is distinct from public.sanitize_equip_random_stats(random_stats, coalesce(identified, true));

  update public.mail_items
     set random_stats = public.sanitize_equip_random_stats(random_stats, coalesce(identified, true))
   where random_stats is distinct from public.sanitize_equip_random_stats(random_stats, coalesce(identified, true));

  update public.trade_items
     set random_stats = public.sanitize_equip_random_stats(random_stats, coalesce(identified, true))
   where random_stats is distinct from public.sanitize_equip_random_stats(random_stats, coalesce(identified, true));
end;
$$;

-- ----------------------------------------------------------------------------
-- 2) calc_character_combat_stats: 착용 장비 접두 5단계(1~5단계, 미지정 시 표준 2단계) 합산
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
  v_clean_rs jsonb := '{}'::jsonb;
  v_affix_tier integer := 2;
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
      coalesce(ci.identified, true) as identified,
      coalesce(ci.random_stats, '{}'::jsonb) as random_stats,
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
      when 'ar_helm_1'             then v_tpl_atk := 0;  v_tpl_def := 3;  v_tpl_hp := 18;  v_is_weapon := false;
      when 'ar_elfcap_1'           then v_tpl_atk := 0;  v_tpl_def := 2;  v_tpl_hp := 12;  v_is_weapon := false;
      when 'ar_hood_1'             then v_tpl_atk := 1;  v_tpl_def := 2;  v_tpl_hp := 0;   v_is_weapon := false;
      when 'ar_mask_1'             then v_tpl_atk := 1;  v_tpl_def := 2;  v_tpl_hp := 0;   v_is_weapon := false;
      when 'helm_warden'           then v_tpl_atk := 2;  v_tpl_def := 8;  v_tpl_hp := 55;  v_is_weapon := false;
      when 'craft_helm_ashguard'   then v_tpl_atk := 3;  v_tpl_def := 13; v_tpl_hp := 95;  v_is_weapon := false;
      when 'ancient_skull_helm'    then v_tpl_atk := 4;  v_tpl_def := 16; v_tpl_hp := 115; v_is_weapon := false;
      when 'helm_tomblord'         then v_tpl_atk := 8;  v_tpl_def := 19; v_tpl_hp := 160; v_is_weapon := false;
      when 'wyrmscale_crest_helm'  then v_tpl_atk := 9;  v_tpl_def := 24; v_tpl_hp := 210; v_is_weapon := false;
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
      when 'ar_shield_1'           then v_tpl_atk := 0;  v_tpl_def := 5;  v_tpl_hp := 30;  v_is_weapon := false;
      when 'craft_sub_boneward'    then v_tpl_atk := 4;  v_tpl_def := 17; v_tpl_hp := 115; v_is_weapon := false;
      when 'craft_sub_ember_talisman' then v_tpl_atk := 5; v_tpl_def := 15; v_tpl_hp := 95; v_is_weapon := false;
      when 'ar_sub_hero'           then v_tpl_atk := 5;  v_tpl_def := 20; v_tpl_hp := 135; v_is_weapon := false;
      when 'archwyrm_heart_aegis'  then v_tpl_atk := 8;  v_tpl_def := 26; v_tpl_hp := 190; v_is_weapon := false;
      when 'ar_cloak_1'            then v_tpl_atk := 0;  v_tpl_def := 3;  v_tpl_hp := 22;  v_is_weapon := false;
      when 'ar_mcloak_1'           then v_tpl_atk := 1;  v_tpl_def := 3;  v_tpl_hp := 0;   v_is_weapon := false;
      when 'cloak_ward'            then v_tpl_atk := 2;  v_tpl_def := 10; v_tpl_hp := 70;  v_is_weapon := false;
      when 'cloak_abyss_veil'      then v_tpl_atk := 3;  v_tpl_def := 14; v_tpl_hp := 95;  v_is_weapon := false;
      when 'ar_gloves_1'           then v_tpl_atk := 1;  v_tpl_def := 2;  v_tpl_hp := 15;  v_is_weapon := false;
      when 'gloves_warden'         then v_tpl_atk := 3;  v_tpl_def := 7;  v_tpl_hp := 50;  v_is_weapon := false;
      when 'gloves_wyrm_grip'      then v_tpl_atk := 6;  v_tpl_def := 13; v_tpl_hp := 95;  v_is_weapon := false;
      when 'ar_boots_1'            then v_tpl_atk := 1;  v_tpl_def := 3;  v_tpl_hp := 0;   v_is_weapon := false;
      when 'boots_warden'          then v_tpl_atk := 2;  v_tpl_def := 7;  v_tpl_hp := 48;  v_is_weapon := false;
      when 'boots_ash_strider'     then v_tpl_atk := 4;  v_tpl_def := 12; v_tpl_hp := 90;  v_is_weapon := false;
      when 'ring_iron_oath'        then v_tpl_atk := 2;  v_tpl_def := 2;  v_tpl_hp := 25;  v_is_weapon := false;
      when 'ring_ember_ruby'       then v_tpl_atk := 4;  v_tpl_def := 4;  v_tpl_hp := 55;  v_is_weapon := false;
      when 'ring_abyss_seal'       then v_tpl_atk := 7;  v_tpl_def := 7;  v_tpl_hp := 95;  v_is_weapon := false;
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

    -- Phase C29: 감정 완료 장비의 접두 1~5단계(affix_tier, 미지정 시 표준 2단계) 능력치 합산
    if v_eq.identified then
      v_clean_rs := public.sanitize_equip_random_stats(v_eq.random_stats, true);
      v_affix_tier := greatest(1, least(5, coalesce((v_clean_rs->>'affix_tier')::int, 2)));

      case coalesce(v_eq.affix_id, '')
        when 'fierce' then
          v_atk := v_atk + case v_affix_tier
            when 1 then 2
            when 2 then 3
            when 3 then 5
            when 4 then 7
            else 9
          end;
        when 'sturdy' then
          v_def := v_def + case v_affix_tier
            when 1 then 2
            when 2 then 3
            when 3 then 5
            when 4 then 7
            else 9
          end;
        when 'warding' then
          v_def := v_def + case v_affix_tier
            when 1 then 1
            when 2 then 1
            when 3 then 2
            when 4 then 2
            else 3
          end;
        else
          null;
      end case;
    end if;
  end loop;

  -- 장비 수집 도감(컬렉션 영구 보너스) ATK / DEF / HP 합산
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
-- 3) api_identify_equip: 미감정 영웅·전설 장비 100% 접두(8종 중 1종) + 1~5단계(affix_tier) 확정
-- ----------------------------------------------------------------------------
create or replace function public.api_identify_equip(
  p_session_token text,
  p_target jsonb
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
  v_target_arg jsonb := coalesce(p_target, '{}'::jsonb);
  v_req_row_id bigint := null;
  v_req_bag_slot smallint := null;
  v_req_item_id text := null;
  v_req_enhance int := null;
  v_target public.character_items%rowtype;
  v_found_target boolean := false;
  v_rarity text := null;
  v_canonical_slot text := 'armor';
  v_slot_group text := 'armor';
  v_scroll_owned int := 0;
  v_remain_deduct int := 1;
  v_scroll_row record;
  v_rand_bytes bytea;
  v_u32 bigint;
  v_total_weight int := 0;
  v_roll_cursor numeric := 0;
  v_cand record;
  v_new_affix text := null;
  v_tier_roll int := 0;
  v_affix_tier int := 2;
  v_random_stats jsonb := '{}'::jsonb;
  v_items jsonb := '[]'::jsonb;
  v_warehouse jsonb := '[]'::jsonb;
begin
  if v_token = '' then
    return jsonb_build_object('ok', false, 'code', 'INVALID_SESSION', 'error', '세션이 만료되었거나 유효하지 않습니다.');
  end if;

  if jsonb_typeof(v_target_arg) <> 'object' then
    return jsonb_build_object('ok', false, 'code', 'INVALID_TARGET', 'error', '감정할 대상 장비 정보가 유효하지 않습니다.');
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

  if v_target_arg ? 'character_item_id'
     and jsonb_typeof(v_target_arg->'character_item_id') in ('number', 'string')
     and (v_target_arg->>'character_item_id') ~ '^\d+$' then
    v_req_row_id := (v_target_arg->>'character_item_id')::bigint;
  elsif v_target_arg ? 'row_id'
     and jsonb_typeof(v_target_arg->'row_id') in ('number', 'string')
     and (v_target_arg->>'row_id') ~ '^\d+$' then
    v_req_row_id := (v_target_arg->>'row_id')::bigint;
  elsif v_target_arg ? 'id'
     and jsonb_typeof(v_target_arg->'id') in ('number', 'string')
     and (v_target_arg->>'id') ~ '^\d+$' then
    v_req_row_id := (v_target_arg->>'id')::bigint;
  end if;

  if v_target_arg ? 'bag_slot'
     and jsonb_typeof(v_target_arg->'bag_slot') in ('number', 'string')
     and (v_target_arg->>'bag_slot') ~ '^-?\d+$' then
    v_req_bag_slot := (v_target_arg->>'bag_slot')::smallint;
  end if;
  v_req_item_id := nullif(trim(coalesce(v_target_arg->>'item_id', '')), '');
  if v_target_arg ? 'enhance' and jsonb_typeof(v_target_arg->'enhance') = 'number' then
    v_req_enhance := (v_target_arg->>'enhance')::int;
  end if;

  if v_req_row_id is not null then
    select *
      into v_target
      from public.character_items ci
     where ci.id = v_req_row_id
       and ci.character_id = v_char.id
       and (v_req_item_id is null or ci.item_id = v_req_item_id);
    v_found_target := found;
  end if;

  if not v_found_target and v_req_bag_slot is not null then
    select *
      into v_target
      from public.character_items ci
     where ci.character_id = v_char.id
       and ci.equipped = false
       and ci.bag_slot = v_req_bag_slot
       and (v_req_item_id is null or ci.item_id = v_req_item_id)
     order by coalesce(ci.identified, true) asc, ci.id asc
     limit 1;
    v_found_target := found;
  end if;

  if not v_found_target and v_req_item_id is not null then
    select *
      into v_target
      from public.character_items ci
     where ci.character_id = v_char.id
       and ci.equipped = false
       and coalesce(ci.bag_slot, 0) < 100
       and ci.item_id = v_req_item_id
       and coalesce(ci.identified, true) = false
       and (v_req_enhance is null or ci.enhance = v_req_enhance)
     order by ci.bag_slot asc nulls last, ci.id asc
     limit 1;
    v_found_target := found;
  end if;

  if not v_found_target then
    return jsonb_build_object(
      'ok', false,
      'code', 'ITEM_NOT_OWNED',
      'error', '감정할 미감정 대상 장비를 가방에서 찾을 수 없습니다.'
    );
  end if;

  if not v_target.equipped and coalesce(v_target.bag_slot, 0) >= 100 then
    return jsonb_build_object(
      'ok', false,
      'code', 'ITEM_IN_WAREHOUSE',
      'error', '창고에 보관 중인 미감정 장비는 가방으로 꺼낸 뒤 감정할 수 있습니다.'
    );
  end if;

  if coalesce(v_target.identified, true) = true then
    return jsonb_build_object(
      'ok', false,
      'code', 'ALREADY_IDENTIFIED',
      'error', '이미 감정이 완료된 장비입니다. 접두·단계 변경은 [🔮 감정 재연마]를 이용하세요.'
    );
  end if;

  case v_target.item_id
    when 'sword_judgment', 'sword_hellfire', 'bow_abyss', 'staff_ember', 'dual_thunder',
         'helm_tomblord', 'armor_goldplate', 'wyrmscale_crest_helm',
         'wyrmscale_plate_armor', 'archwyrm_heart_aegis', 'neck_archwyrm_fang' then
      v_rarity := 'legend';
    when 'sword_oath', 'wp_elf_3', 'wp_wiz_3', 'dual_obsidian', 'ar_armor_hero', 'ar_sub_hero',
         'craft_sword_ashforged', 'craft_bow_ironwood', 'craft_staff_ashbone', 'craft_dual_fangblade',
         'craft_helm_ashguard', 'craft_armor_hellforged', 'craft_sub_boneward', 'craft_sub_ember_talisman',
         'bonecarved_greatsword', 'bonecarved_longbow', 'wraithbone_staff', 'shadowbone_twinblade',
         'ancient_skull_helm', 'ancient_bone_armor', 'cloak_abyss_veil', 'gloves_wyrm_grip',
         'boots_ash_strider', 'ring_abyss_seal' then
      v_rarity := 'hero';
    else
      return jsonb_build_object(
        'ok', false,
        'code', 'RARITY_NOT_ELIGIBLE',
        'item_id', v_target.item_id,
        'error', '영웅 이상(영웅·전설) 등급 미감정 장비만 감정할 수 있습니다.'
      );
  end case;

  -- 감정 주문서(identify_scroll) 보유 수량 확인 및 1장 원자 차감
  select coalesce(sum(ci.qty), 0)::int
    into v_scroll_owned
    from public.character_items ci
   where ci.character_id = v_char.id
     and ci.equipped = false
     and ci.equip_slot is null
     and coalesce(ci.bag_slot, 0) < 100
     and ci.item_id = 'identify_scroll';

  if v_scroll_owned < 1 then
    return jsonb_build_object(
      'ok', false,
      'code', 'NO_IDENTIFY_SCROLL',
      'owned_qty', v_scroll_owned,
      'required_qty', 1,
      'error', '가방에 [감정 주문서]가 부족합니다. 도라의 잡화 상점에서 구매하세요.'
    );
  end if;

  v_remain_deduct := 1;
  for v_scroll_row in
    select ci.id, ci.qty
      from public.character_items ci
     where ci.character_id = v_char.id
       and ci.equipped = false
       and ci.equip_slot is null
       and coalesce(ci.bag_slot, 0) < 100
       and ci.item_id = 'identify_scroll'
     order by ci.bag_slot asc nulls last, ci.id asc
  loop
    exit when v_remain_deduct <= 0;
    if v_scroll_row.qty <= v_remain_deduct then
      delete from public.character_items where id = v_scroll_row.id;
      v_remain_deduct := v_remain_deduct - v_scroll_row.qty;
    else
      update public.character_items
         set qty = v_scroll_row.qty - v_remain_deduct
       where id = v_scroll_row.id;
      v_remain_deduct := 0;
    end if;
  end loop;

  -- 부위 그룹 분류 (weapon / armor / accessory)
  v_canonical_slot := lower(trim(coalesce(v_target.equip_slot, '')));
  if v_canonical_slot = '' then
    if v_target.item_id in (
         'sword_judgment', 'sword_hellfire', 'bow_abyss', 'staff_ember', 'dual_thunder',
         'sword_oath', 'wp_elf_3', 'wp_wiz_3', 'dual_obsidian',
         'craft_sword_ashforged', 'craft_bow_ironwood', 'craft_staff_ashbone', 'craft_dual_fangblade',
         'bonecarved_greatsword', 'bonecarved_longbow', 'wraithbone_staff', 'shadowbone_twinblade'
       ) then
      v_canonical_slot := 'weapon';
    elsif v_target.item_id in ('ring_abyss_seal', 'neck_archwyrm_fang') then
      v_canonical_slot := 'necklace';
    else
      v_canonical_slot := 'armor';
    end if;
  end if;

  if v_canonical_slot = 'weapon' then
    v_slot_group := 'weapon';
  elsif v_canonical_slot in ('ring', 'ring1', 'ring2', 'necklace') then
    v_slot_group := 'accessory';
  else
    v_slot_group := 'armor';
  end if;

  -- CSPRNG 16바이트 추출
  v_rand_bytes := extensions.gen_random_bytes(16);

  -- ① 100% 유효 8종 접두 각인 중 1종 추첨 (부위 그룹 가중치 반영)
  select coalesce(sum(raw.w), 0)::int
    into v_total_weight
    from (
      values
        ('fierce',   case v_slot_group when 'weapon' then 26 when 'accessory' then 8  else 6  end, 1),
        ('keen',     case v_slot_group when 'weapon' then 24 when 'accessory' then 18 else 8  end, 2),
        ('sturdy',   case v_slot_group when 'weapon' then 4  when 'accessory' then 6  else 22 end, 3),
        ('vital',    case v_slot_group when 'weapon' then 6  when 'accessory' then 12 else 22 end, 4),
        ('arcane',   case v_slot_group when 'weapon' then 12 when 'accessory' then 15 else 10 end, 5),
        ('vampiric', case v_slot_group when 'weapon' then 20 when 'accessory' then 15 else 6  end, 6),
        ('avarice',  case v_slot_group when 'weapon' then 4  when 'accessory' then 18 else 10 end, 7),
        ('warding',  case v_slot_group when 'weapon' then 4  when 'accessory' then 8  else 16 end, 8)
    ) as raw(affix_id, w, ord);

  v_u32 := (get_byte(v_rand_bytes, 0)::bigint << 24)
         + (get_byte(v_rand_bytes, 1)::bigint << 16)
         + (get_byte(v_rand_bytes, 2)::bigint << 8)
         +  get_byte(v_rand_bytes, 3)::bigint;
  v_roll_cursor := (v_u32::numeric / 4294967296.0) * v_total_weight::numeric;

  for v_cand in
    select raw.affix_id, raw.w
      from (
        values
          ('fierce',   case v_slot_group when 'weapon' then 26 when 'accessory' then 8  else 6  end, 1),
          ('keen',     case v_slot_group when 'weapon' then 24 when 'accessory' then 18 else 8  end, 2),
          ('sturdy',   case v_slot_group when 'weapon' then 4  when 'accessory' then 6  else 22 end, 3),
          ('vital',    case v_slot_group when 'weapon' then 6  when 'accessory' then 12 else 22 end, 4),
          ('arcane',   case v_slot_group when 'weapon' then 12 when 'accessory' then 15 else 10 end, 5),
          ('vampiric', case v_slot_group when 'weapon' then 20 when 'accessory' then 15 else 6  end, 6),
          ('avarice',  case v_slot_group when 'weapon' then 4  when 'accessory' then 18 else 10 end, 7),
          ('warding',  case v_slot_group when 'weapon' then 4  when 'accessory' then 8  else 16 end, 8)
      ) as raw(affix_id, w, ord)
     order by raw.ord asc
  loop
    v_roll_cursor := v_roll_cursor - v_cand.w;
    v_new_affix := v_cand.affix_id;
    if v_roll_cursor < 0 then
      exit;
    end if;
  end loop;

  -- ② 접두 5단계(1~5단계) 티어 추첨 (영웅: 20/30/26/16/8%, 전설: 10/20/32/24/14%)
  v_u32 := (get_byte(v_rand_bytes, 4)::bigint << 24)
         + (get_byte(v_rand_bytes, 5)::bigint << 16)
         + (get_byte(v_rand_bytes, 6)::bigint << 8)
         +  get_byte(v_rand_bytes, 7)::bigint;
  v_tier_roll := floor((v_u32::numeric / 4294967296.0) * 100.0)::int;

  if v_rarity = 'legend' then
    if v_tier_roll < 10 then
      v_affix_tier := 1;
    elsif v_tier_roll < 30 then
      v_affix_tier := 2;
    elsif v_tier_roll < 62 then
      v_affix_tier := 3;
    elsif v_tier_roll < 86 then
      v_affix_tier := 4;
    else
      v_affix_tier := 5;
    end if;
  else
    if v_tier_roll < 20 then
      v_affix_tier := 1;
    elsif v_tier_roll < 50 then
      v_affix_tier := 2;
    elsif v_tier_roll < 76 then
      v_affix_tier := 3;
    elsif v_tier_roll < 92 then
      v_affix_tier := 4;
    else
      v_affix_tier := 5;
    end if;
  end if;

  v_random_stats := jsonb_build_object('affix_tier', v_affix_tier);

  update public.character_items
     set identified = true,
         affix_id = v_new_affix,
         random_stats = v_random_stats
   where id = v_target.id;

  update public.characters
     set updated_at = v_now
   where id = v_char.id;

  insert into public.audit_log (rpc_name, actor_character_id, payload, ok)
  values (
    'api_identify_equip',
    v_char.id,
    jsonb_build_object(
      'target_row_id', v_target.id,
      'item_id', v_target.item_id,
      'enhance', v_target.enhance,
      'rarity', v_rarity,
      'slot_group', v_slot_group,
      'new_affix_id', v_new_affix,
      'affix_tier', v_affix_tier,
      'random_stats', v_random_stats,
      'scroll_remaining', greatest(0, v_scroll_owned - 1)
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
     and coalesce(ci.bag_slot, -1) >= 100;

  return jsonb_build_object(
    'ok', true,
    'target_row_id', v_target.id,
    'item_id', v_target.item_id,
    'enhance', v_target.enhance,
    'equip_slot', v_canonical_slot,
    'rarity', v_rarity,
    'identified', true,
    'new_affix_id', v_new_affix,
    'affix_tier', v_affix_tier,
    'random_stats', v_random_stats,
    'scroll_remaining', greatest(0, v_scroll_owned - 1),
    'cur', v_char.cur,
    'items', v_items,
    'warehouse', v_warehouse,
    'server_time', v_now
  );
end;
$$;

-- ----------------------------------------------------------------------------
-- 4) api_reforge_equip_affix: 엔드 콘텐츠 재연마(영웅 10만 / 전설 50만 뎅) + 새 접두 & 1~5단계 추첨
-- ----------------------------------------------------------------------------
create or replace function public.api_reforge_equip_affix(
  p_session_token text,
  p_target jsonb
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
  v_target_arg jsonb := coalesce(p_target, '{}'::jsonb);
  v_req_row_id bigint := null;
  v_req_equipped boolean := null;
  v_req_equip_slot text := null;
  v_req_bag_slot smallint := null;
  v_req_item_id text := null;
  v_req_enhance int := null;
  v_target public.character_items%rowtype;
  v_found_target boolean := false;
  v_rarity text;
  v_canonical_slot text;
  v_cronia_cost bigint;
  v_materials jsonb;
  v_mat jsonb;
  v_mat_id text;
  v_mat_req_qty int;
  v_mat_owned_qty int;
  v_remain_deduct int;
  v_ci record;
  v_prev_affix text;
  v_prev_tier int := null;
  v_slot_profile text;
  v_rand_bytes bytea;
  v_rand_u32 bigint;
  v_total_weight int := 0;
  v_roll_cursor numeric;
  v_cand record;
  v_new_affix text := null;
  v_tier_roll int := 0;
  v_new_tier int := 2;
  v_random_stats jsonb := '{}'::jsonb;
  v_new_cur bigint;
  v_is_sanctuary_holder boolean := false;
  v_st record;
  v_new_max_hp int;
  v_new_hp int;
  v_items jsonb := '[]'::jsonb;
  v_warehouse jsonb := '[]'::jsonb;
begin
  if v_token = '' then
    return jsonb_build_object('ok', false, 'code', 'INVALID_SESSION', 'error', '세션이 만료되었거나 유효하지 않습니다.');
  end if;

  if jsonb_typeof(v_target_arg) <> 'object' then
    return jsonb_build_object('ok', false, 'code', 'INVALID_TARGET', 'error', '감정 재연마 대상 정보가 유효하지 않습니다.');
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

  if v_target_arg ? 'character_item_id'
     and jsonb_typeof(v_target_arg->'character_item_id') in ('number', 'string')
     and (v_target_arg->>'character_item_id') ~ '^\d+$' then
    v_req_row_id := (v_target_arg->>'character_item_id')::bigint;
  elsif v_target_arg ? 'row_id'
     and jsonb_typeof(v_target_arg->'row_id') in ('number', 'string')
     and (v_target_arg->>'row_id') ~ '^\d+$' then
    v_req_row_id := (v_target_arg->>'row_id')::bigint;
  elsif v_target_arg ? 'id'
     and jsonb_typeof(v_target_arg->'id') in ('number', 'string')
     and (v_target_arg->>'id') ~ '^\d+$' then
    v_req_row_id := (v_target_arg->>'id')::bigint;
  end if;

  if v_target_arg ? 'equipped' and jsonb_typeof(v_target_arg->'equipped') = 'boolean' then
    v_req_equipped := (v_target_arg->>'equipped')::boolean;
  end if;

  v_req_equip_slot := nullif(trim(coalesce(v_target_arg->>'equip_slot', '')), '');
  if v_target_arg ? 'bag_slot'
     and jsonb_typeof(v_target_arg->'bag_slot') in ('number', 'string')
     and (v_target_arg->>'bag_slot') ~ '^-?\d+$' then
    v_req_bag_slot := (v_target_arg->>'bag_slot')::smallint;
  end if;
  v_req_item_id := nullif(trim(coalesce(v_target_arg->>'item_id', '')), '');
  if v_target_arg ? 'enhance' and jsonb_typeof(v_target_arg->'enhance') = 'number' then
    v_req_enhance := (v_target_arg->>'enhance')::int;
  elsif v_target_arg ? 'enchant' and jsonb_typeof(v_target_arg->'enchant') = 'number' then
    v_req_enhance := (v_target_arg->>'enchant')::int;
  end if;

  if v_req_row_id is not null then
    select *
      into v_target
      from public.character_items ci
     where ci.id = v_req_row_id
       and ci.character_id = v_char.id
       and (v_req_item_id is null or ci.item_id = v_req_item_id);
    v_found_target := found;
  end if;

  if not v_found_target and v_req_equipped = true and v_req_equip_slot is not null then
    select *
      into v_target
      from public.character_items ci
     where ci.character_id = v_char.id
       and ci.equipped = true
       and ci.equip_slot = v_req_equip_slot
       and (v_req_item_id is null or ci.item_id = v_req_item_id)
     limit 1;
    v_found_target := found;
  end if;

  if not v_found_target and coalesce(v_req_equipped, false) = false and v_req_bag_slot is not null then
    select *
      into v_target
      from public.character_items ci
     where ci.character_id = v_char.id
       and ci.equipped = false
       and ci.bag_slot = v_req_bag_slot
       and (v_req_item_id is null or ci.item_id = v_req_item_id)
     order by ci.id asc
     limit 1;
    v_found_target := found;
  end if;

  if not v_found_target and v_req_item_id is not null then
    select *
      into v_target
      from public.character_items ci
     where ci.character_id = v_char.id
       and (v_req_equipped is null or ci.equipped = v_req_equipped)
       and coalesce(ci.bag_slot, 0) < 100
       and ci.item_id = v_req_item_id
       and (v_req_enhance is null or ci.enhance = v_req_enhance)
     order by coalesce(ci.locked, false) asc, ci.bag_slot asc nulls first, ci.id asc
     limit 1;
    v_found_target := found;
  end if;

  if not v_found_target then
    return jsonb_build_object(
      'ok', false,
      'code', 'ITEM_NOT_OWNED',
      'error', '감정 재연마할 대상 장비를 찾을 수 없습니다.'
    );
  end if;

  if not v_target.equipped and coalesce(v_target.bag_slot, 0) >= 100 then
    return jsonb_build_object(
      'ok', false,
      'code', 'ITEM_IN_WAREHOUSE',
      'error', '창고에 보관 중인 장비는 가방으로 꺼낸 뒤 감정 재연마할 수 있습니다.'
    );
  end if;

  if coalesce(v_target.identified, true) = false then
    return jsonb_build_object(
      'ok', false,
      'code', 'UNIDENTIFIED_EQUIP',
      'error', '미감정 장비는 [감정 주문서]로 먼저 감정한 뒤에만 재연마할 수 있습니다.'
    );
  end if;

  if coalesce(v_target.locked, false) = true then
    return jsonb_build_object(
      'ok', false,
      'code', 'ITEM_LOCKED',
      'error', '잠금(🔒) 보호 중인 장비는 잠금을 해제한 뒤 감정 재연마할 수 있습니다.'
    );
  end if;

  case v_target.item_id
    -- 전설 장비 11종 (500,000 뎅 + 별철 2 + 업화의 불씨 1)
    when 'sword_judgment', 'sword_hellfire', 'bow_abyss', 'staff_ember', 'dual_thunder',
         'helm_tomblord', 'armor_goldplate', 'wyrmscale_crest_helm',
         'wyrmscale_plate_armor', 'archwyrm_heart_aegis', 'neck_archwyrm_fang' then
      v_rarity := 'legend';
      v_cronia_cost := 500000;
      v_materials := '[{"item_id":"star_iron","qty":2},{"item_id":"hellfire_ember","qty":1}]'::jsonb;
    -- 영웅 장비 24종 (100,000 뎅 + 별철 1 + 비전 양피지 조각 3)
    when 'sword_oath', 'wp_elf_3', 'wp_wiz_3', 'dual_obsidian', 'ar_armor_hero', 'ar_sub_hero',
         'craft_sword_ashforged', 'craft_bow_ironwood', 'craft_staff_ashbone', 'craft_dual_fangblade',
         'craft_helm_ashguard', 'craft_armor_hellforged', 'craft_sub_boneward', 'craft_sub_ember_talisman',
         'bonecarved_greatsword', 'bonecarved_longbow', 'wraithbone_staff', 'shadowbone_twinblade',
         'ancient_skull_helm', 'ancient_bone_armor', 'cloak_abyss_veil', 'gloves_wyrm_grip',
         'boots_ash_strider', 'ring_abyss_seal' then
      v_rarity := 'hero';
      v_cronia_cost := 100000;
      v_materials := '[{"item_id":"star_iron","qty":1},{"item_id":"arcane_parchment_scrap","qty":3}]'::jsonb;
    -- 희귀 장비 11종 (3,800 뎅 + 비전 양피지 조각 2 + 고대 해골 파편 2)
    when 'wp_knight_2', 'wp_elf_2', 'wp_wiz_2', 'wp_dark_2', 'helm_warden', 'armor_warden',
         'cloak_ward', 'gloves_warden', 'boots_warden', 'ring_ember_ruby', 'neck_warden_pendant' then
      v_rarity := 'rare';
      v_cronia_cost := 3800;
      v_materials := '[{"item_id":"arcane_parchment_scrap","qty":2},{"item_id":"ancient_bone_shard","qty":2}]'::jsonb;
    -- 일반 장비 19종 (1,200 뎅 + 잿빛 철광석 2)
    when 'wp_knight_1', 'wp_elf_1', 'wp_wiz_1', 'wp_dark_1',
         'ar_helm_1', 'ar_elfcap_1', 'ar_hood_1', 'ar_mask_1',
         'ar_chain_1', 'ar_tunic_1', 'ar_robe_1', 'ar_leather_1',
         'ar_shield_1', 'ar_cloak_1', 'ar_mcloak_1', 'ar_boots_1',
         'ar_gloves_1', 'ring_iron_oath', 'neck_whisper_charm' then
      v_rarity := 'common';
      v_cronia_cost := 1200;
      v_materials := '[{"item_id":"ash_iron_ore","qty":2}]'::jsonb;
    else
      return jsonb_build_object(
        'ok', false,
        'code', 'NOT_EQUIPMENT',
        'item_id', v_target.item_id,
        'error', '장비 아이템만 감정 재연마할 수 있습니다.'
      );
  end case;

  if v_char.cur < v_cronia_cost then
    return jsonb_build_object(
      'ok', false,
      'code', 'INSUFFICIENT_CRONIA',
      'required_cur', v_cronia_cost,
      'current_cur', v_char.cur,
      'error', '감정 재연마 비용 뎅이 부족합니다.'
    );
  end if;

  for v_mat in select jsonb_array_elements(v_materials)
  loop
    v_mat_id := v_mat->>'item_id';
    v_mat_req_qty := (v_mat->>'qty')::int;

    select coalesce(sum(ci.qty), 0)::int
      into v_mat_owned_qty
      from public.character_items ci
     where ci.character_id = v_char.id
       and ci.equipped = false
       and coalesce(ci.bag_slot, 0) < 100
       and ci.item_id = v_mat_id
       and ci.enhance = 0
       and ci.equip_slot is null;

    if v_mat_owned_qty < v_mat_req_qty then
      return jsonb_build_object(
        'ok', false,
        'code', 'INSUFFICIENT_MATERIALS',
        'material_id', v_mat_id,
        'required_qty', v_mat_req_qty,
        'owned_qty', v_mat_owned_qty,
        'error', format('감정 재연마 재료(%s)가 부족합니다. (보유 %s / 필요 %s)', v_mat_id, v_mat_owned_qty, v_mat_req_qty)
      );
    end if;
  end loop;

  -- 재료 차감
  for v_mat in select jsonb_array_elements(v_materials)
  loop
    v_mat_id := v_mat->>'item_id';
    v_remain_deduct := (v_mat->>'qty')::int;

    for v_ci in
      select ci.id, ci.qty
        from public.character_items ci
       where ci.character_id = v_char.id
         and ci.equipped = false
         and coalesce(ci.bag_slot, 0) < 100
         and ci.item_id = v_mat_id
         and ci.enhance = 0
         and ci.equip_slot is null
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
      raise exception 'REFORGE_MATERIAL_DEDUCTION_MISMATCH';
    end if;
  end loop;

  v_prev_affix := nullif(lower(trim(coalesce(v_target.affix_id, ''))), '');
  if v_prev_affix is not null then
    v_prev_tier := greatest(
      1,
      least(
        5,
        coalesce((public.sanitize_equip_random_stats(v_target.random_stats, true)->>'affix_tier')::int, 2)
      )
    );
  end if;

  v_canonical_slot := coalesce(
    nullif(trim(coalesce(v_target.equip_slot, '')), ''),
    case
      when v_target.item_id in (
        'wp_knight_1', 'wp_elf_1', 'wp_wiz_1', 'wp_dark_1',
        'wp_knight_2', 'wp_elf_2', 'wp_wiz_2', 'wp_dark_2',
        'sword_oath', 'wp_elf_3', 'wp_wiz_3', 'dual_obsidian',
        'sword_judgment', 'sword_hellfire', 'bow_abyss', 'staff_ember', 'dual_thunder',
        'craft_sword_ashforged', 'craft_bow_ironwood', 'craft_staff_ashbone', 'craft_dual_fangblade',
        'bonecarved_greatsword', 'bonecarved_longbow', 'wraithbone_staff', 'shadowbone_twinblade'
      ) then 'weapon'
      when v_target.item_id in (
        'ring_iron_oath', 'ring_ember_ruby', 'ring_abyss_seal',
        'neck_whisper_charm', 'neck_warden_pendant', 'neck_archwyrm_fang'
      ) then 'necklace'
      else 'armor'
    end
  );

  v_slot_profile := case
    when v_canonical_slot = 'weapon' then 'weapon'
    when v_canonical_slot in ('ring', 'ring1', 'ring2', 'necklace') then 'accessory'
    else 'armor'
  end;

  select coalesce(sum(t.w), 0)::int
    into v_total_weight
    from (
      values
        ('keen',     case v_slot_profile when 'weapon' then 24 when 'accessory' then 18 else 8 end,  1),
        ('fierce',   case v_slot_profile when 'weapon' then 26 when 'accessory' then 8  else 6 end,  2),
        ('sturdy',   case v_slot_profile when 'weapon' then 4  when 'accessory' then 6  else 22 end, 3),
        ('vital',    case v_slot_profile when 'weapon' then 6  when 'accessory' then 12 else 22 end, 4),
        ('arcane',   case v_slot_profile when 'weapon' then 12 when 'accessory' then 15 else 10 end, 5),
        ('vampiric', case v_slot_profile when 'weapon' then 20 when 'accessory' then 15 else 6 end,  6),
        ('avarice',  case v_slot_profile when 'weapon' then 4  when 'accessory' then 18 else 10 end, 7),
        ('warding',  case v_slot_profile when 'weapon' then 4  when 'accessory' then 8  else 16 end, 8)
    ) as t(affix_id, w, ord)
   where t.affix_id is distinct from v_prev_affix;

  v_rand_bytes := extensions.gen_random_bytes(8);
  v_rand_u32 :=
      (get_byte(v_rand_bytes, 0)::bigint << 24)
    + (get_byte(v_rand_bytes, 1)::bigint << 16)
    + (get_byte(v_rand_bytes, 2)::bigint << 8)
    + get_byte(v_rand_bytes, 3)::bigint;

  v_roll_cursor := ((v_rand_u32::numeric) / 4294967296.0) * v_total_weight;

  for v_cand in
    select t.affix_id, t.w
      from (
        values
          ('keen',     case v_slot_profile when 'weapon' then 24 when 'accessory' then 18 else 8 end,  1),
          ('fierce',   case v_slot_profile when 'weapon' then 26 when 'accessory' then 8  else 6 end,  2),
          ('sturdy',   case v_slot_profile when 'weapon' then 4  when 'accessory' then 6  else 22 end, 3),
          ('vital',    case v_slot_profile when 'weapon' then 6  when 'accessory' then 12 else 22 end, 4),
          ('arcane',   case v_slot_profile when 'weapon' then 12 when 'accessory' then 15 else 10 end, 5),
          ('vampiric', case v_slot_profile when 'weapon' then 20 when 'accessory' then 15 else 6 end,  6),
          ('avarice',  case v_slot_profile when 'weapon' then 4  when 'accessory' then 18 else 10 end, 7),
          ('warding',  case v_slot_profile when 'weapon' then 4  when 'accessory' then 8  else 16 end, 8)
      ) as t(affix_id, w, ord)
     where t.affix_id is distinct from v_prev_affix
     order by t.ord asc
  loop
    v_roll_cursor := v_roll_cursor - v_cand.w;
    v_new_affix := v_cand.affix_id;
    if v_roll_cursor < 0 then
      exit;
    end if;
  end loop;

  -- 등급별 1~5단계(affix_tier) 동시 추첨
  v_rand_u32 :=
      (get_byte(v_rand_bytes, 4)::bigint << 24)
    + (get_byte(v_rand_bytes, 5)::bigint << 16)
    + (get_byte(v_rand_bytes, 6)::bigint << 8)
    + get_byte(v_rand_bytes, 7)::bigint;
  v_tier_roll := floor((v_rand_u32::numeric / 4294967296.0) * 100.0)::int;

  if v_rarity = 'legend' then
    if v_tier_roll < 10 then v_new_tier := 1;
    elsif v_tier_roll < 30 then v_new_tier := 2;
    elsif v_tier_roll < 62 then v_new_tier := 3;
    elsif v_tier_roll < 86 then v_new_tier := 4;
    else v_new_tier := 5;
    end if;
  elsif v_rarity = 'hero' then
    if v_tier_roll < 20 then v_new_tier := 1;
    elsif v_tier_roll < 50 then v_new_tier := 2;
    elsif v_tier_roll < 76 then v_new_tier := 3;
    elsif v_tier_roll < 92 then v_new_tier := 4;
    else v_new_tier := 5;
    end if;
  else
    if v_tier_roll < 28 then v_new_tier := 1;
    elsif v_tier_roll < 70 then v_new_tier := 2;
    elsif v_tier_roll < 90 then v_new_tier := 3;
    elsif v_tier_roll < 98 then v_new_tier := 4;
    else v_new_tier := 5;
    end if;
  end if;

  v_random_stats := jsonb_build_object('affix_tier', v_new_tier);

  update public.character_items
     set affix_id = v_new_affix,
         random_stats = v_random_stats
   where id = v_target.id;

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

  select * into v_st from public.calc_character_combat_stats(v_char.id);
  v_new_max_hp := greatest(1, coalesce(v_st.max_hp, v_char.max_hp, 240));
  if v_is_sanctuary_holder then
    v_new_max_hp := greatest(1, floor(v_new_max_hp::numeric * 1.03)::int);
  end if;
  v_new_hp := least(v_new_max_hp, greatest(1, coalesce(v_char.hp, v_new_max_hp)));

  update public.characters
     set cur = cur - v_cronia_cost,
         max_hp = v_new_max_hp,
         hp = v_new_hp,
         updated_at = v_now
   where id = v_char.id
   returning cur into v_new_cur;

  insert into public.audit_log (rpc_name, actor_character_id, payload, ok)
  values (
    'api_reforge_equip_affix',
    v_char.id,
    jsonb_build_object(
      'target_row_id', v_target.id,
      'item_id', v_target.item_id,
      'enhance', v_target.enhance,
      'equipped', v_target.equipped,
      'equip_slot', v_target.equip_slot,
      'bag_slot', v_target.bag_slot,
      'rarity', v_rarity,
      'previous_affix_id', v_prev_affix,
      'previous_affix_tier', v_prev_tier,
      'new_affix_id', v_new_affix,
      'new_affix_tier', v_new_tier,
      'random_stats', v_random_stats,
      'cronia_cost', v_cronia_cost,
      'materials', v_materials,
      'before_cur', v_char.cur,
      'after_cur', v_new_cur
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
     and coalesce(ci.bag_slot, -1) >= 100;

  return jsonb_build_object(
    'ok', true,
    'target_row_id', v_target.id,
    'item_id', v_target.item_id,
    'enhance', v_target.enhance,
    'equipped', v_target.equipped,
    'equip_slot', v_target.equip_slot,
    'bag_slot', v_target.bag_slot,
    'rarity', v_rarity,
    'previous_affix_id', v_prev_affix,
    'previous_affix_tier', v_prev_tier,
    'new_affix_id', v_new_affix,
    'new_affix_tier', v_new_tier,
    'random_stats', v_random_stats,
    'cronia_cost', v_cronia_cost,
    'materials', v_materials,
    'before_cur', v_char.cur,
    'cur', v_new_cur,
    'items', v_items,
    'warehouse', v_warehouse,
    'server_time', v_now
  );
end;
$$;

-- ----------------------------------------------------------------------------
-- 5) api_health: Phase C29 스키마 버전 및 접두 5단계 · 엔드 재연마(10만/50만 뎅) 메타 노출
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
    'schema_version', '20270101233500_phase_c29_tiered_affix_identify_and_endgame_reforge',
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
    'max_save_items', 220,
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
    'party_exp_bonus_pct', jsonb_build_object('1', 100, '2', 130, '3', 155, '4', 180)
  );
end;
$$;

-- ----------------------------------------------------------------------------
-- 6) 실행 권한 명시적 회수·부여 및 PostgREST 스키마 캐시 리로드
-- ----------------------------------------------------------------------------
revoke all on function public.sanitize_equip_random_stats(jsonb, boolean) from public, anon, authenticated;
revoke all on function public.calc_character_combat_stats(uuid) from public, anon, authenticated;

revoke all on function public.api_identify_equip(text, jsonb) from public;
revoke all on function public.api_reforge_equip_affix(text, jsonb) from public;
revoke all on function public.api_health() from public;

grant execute on function public.api_identify_equip(text, jsonb) to anon, authenticated;
grant execute on function public.api_reforge_equip_affix(text, jsonb) to anon, authenticated;
grant execute on function public.api_health() to anon, authenticated;

notify pgrst, 'reload schema';
