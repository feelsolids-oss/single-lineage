-- ============================================================================
-- 20270102190000_phase_c51_carbon_audit_sync.sql
-- 발트라 연대기 Phase C47~C51 카본 정밀 재감사 멱등 동기화:
--   1) public.calc_character_combat_stats(uuid): 수집 도감 160인장(+140 HP) · 194인장(공격 +7 · 방어 +7 · HP +200) 마일스톤 클라이언트 equipCollection.js 1:1 정수 일치
--   2) public.api_craft_item(text, text, integer): 고룡 비늘 갑주(craft_wyrmscale_plate_armor, 32,000뎅) · 업화 심장 수호부(craft_archwyrm_heart_aegis, 28,000뎅) 비용·재료 클라이언트 items.json 1:1 동기화
--   3) public.api_health(): C47~C51 본문 100% 보존 + schema_version 20270102190000_phase_c51_carbon_audit_sync 갱신
-- - 재실행 가능한 100% 멱등(Idempotent) SQL (2회 연속 실행 시 오류 0건)
-- - 신규 테이블·컬럼 추가 0건 (코어 16 / 물리 19 테이블 상한 고정)
-- - 모든 SECURITY DEFINER 함수는 SET search_path = public, extensions 고정
-- - GOWON 공유 프로젝트 내 타 앱 보호 테이블(8종) 절대 불가침
-- ============================================================================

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
  v_ancient_relic_raw jsonb := '{}'::jsonb;
  v_ancient_relic jsonb := '{}'::jsonb;
  v_relic_ranks jsonb := '{}'::jsonb;
  v_slot_awakenings jsonb := '{}'::jsonb;
  v_r_blade integer := 0;
  v_r_bastion integer := 0;
  v_r_chalice integer := 0;
  v_r_wyrm integer := 0;
  v_total_relic_rank integer := 0;
  v_slot_star integer := 0;
  v_is_hero_plus_eq boolean := false;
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
  v_set_knight_cnt integer := 0;
  v_set_elf_cnt integer := 0;
  v_set_wizard_cnt integer := 0;
  v_set_dark_cnt integer := 0;
  v_seen_set_slots text[] := array[]::text[];
begin
  select
    c.class_id,
    greatest(1, least(60, coalesce(c.level::int, 1))),
    case
      when c.equip_collection is not null and jsonb_typeof(c.equip_collection) = 'array'
        then c.equip_collection
      else '[]'::jsonb
    end,
    coalesce(c.ancient_relic, '{}'::jsonb)
    into v_class, v_lv, v_equip_collection, v_ancient_relic_raw
    from public.characters c
   where c.id = p_character_id
   limit 1;

  if not found then
    return query select 18, 7, 240;
    return;
  end if;

  v_ancient_relic := public.sanitize_ancient_relic(v_ancient_relic_raw);
  v_relic_ranks := v_ancient_relic->'relics';
  v_slot_awakenings := v_ancient_relic->'slot_awakenings';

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
      when 'sub_ironwall_buckler' then v_tpl_atk := 1; v_tpl_def := 10; v_tpl_hp := 68; v_is_weapon := false;
      when 'sub_whisper_ward' then v_tpl_atk := 3; v_tpl_def := 8; v_tpl_hp := 50; v_is_weapon := false;
      when 'sub_eclipse_grimoire' then v_tpl_atk := 11; v_tpl_def := 20; v_tpl_hp := 155; v_is_weapon := false;
      when 'neck_bone_talisman' then v_tpl_atk := 5; v_tpl_def := 8; v_tpl_hp := 115; v_is_weapon := false;
      when 'neck_starlight_medallion' then v_tpl_atk := 6; v_tpl_def := 7; v_tpl_hp := 95; v_is_weapon := false;
      when 'neck_void_sovereign' then v_tpl_atk := 10; v_tpl_def := 12; v_tpl_hp := 175; v_is_weapon := false;
      when 'ring_blood_oath' then v_tpl_atk := 8; v_tpl_def := 5; v_tpl_hp := 85; v_is_weapon := false;
      when 'ring_archwyrm_ember' then v_tpl_atk := 11; v_tpl_def := 8; v_tpl_hp := 130; v_is_weapon := false;
      when 'ring_void_bastion' then v_tpl_atk := 8; v_tpl_def := 12; v_tpl_hp := 165; v_is_weapon := false;
      when 'cloak_wyrmwing_shroud' then v_tpl_atk := 5; v_tpl_def := 16; v_tpl_hp := 125; v_is_weapon := false;
      when 'gloves_shadow_gauntlet' then v_tpl_atk := 7; v_tpl_def := 11; v_tpl_hp := 85; v_is_weapon := false;
      when 'boots_wyrmscale_greaves' then v_tpl_atk := 6; v_tpl_def := 15; v_tpl_hp := 120; v_is_weapon := false;
      when 'set_knight_citadel_helm' then v_tpl_atk := 8; v_tpl_def := 22; v_tpl_hp := 195; v_is_weapon := false;
      when 'set_knight_citadel_armor' then v_tpl_atk := 9; v_tpl_def := 41; v_tpl_hp := 330; v_is_weapon := false;
      when 'set_knight_citadel_cloak' then v_tpl_atk := 6; v_tpl_def := 19; v_tpl_hp := 160; v_is_weapon := false;
      when 'set_knight_citadel_gloves' then v_tpl_atk := 8; v_tpl_def := 17; v_tpl_hp := 145; v_is_weapon := false;
      when 'set_knight_citadel_boots' then v_tpl_atk := 6; v_tpl_def := 18; v_tpl_hp := 150; v_is_weapon := false;
      when 'set_elf_windstalker_helm' then v_tpl_atk := 9; v_tpl_def := 18; v_tpl_hp := 165; v_is_weapon := false;
      when 'set_elf_windstalker_armor' then v_tpl_atk := 11; v_tpl_def := 34; v_tpl_hp := 265; v_is_weapon := false;
      when 'set_elf_windstalker_cloak' then v_tpl_atk := 8; v_tpl_def := 16; v_tpl_hp := 135; v_is_weapon := false;
      when 'set_elf_windstalker_gloves' then v_tpl_atk := 10; v_tpl_def := 14; v_tpl_hp := 120; v_is_weapon := false;
      when 'set_elf_windstalker_boots' then v_tpl_atk := 8; v_tpl_def := 15; v_tpl_hp := 130; v_is_weapon := false;
      when 'set_wizard_nebula_helm' then v_tpl_atk := 10; v_tpl_def := 17; v_tpl_hp := 145; v_is_weapon := false;
      when 'set_wizard_nebula_armor' then v_tpl_atk := 12; v_tpl_def := 31; v_tpl_hp := 245; v_is_weapon := false;
      when 'set_wizard_nebula_cloak' then v_tpl_atk := 9; v_tpl_def := 15; v_tpl_hp := 125; v_is_weapon := false;
      when 'set_wizard_nebula_gloves' then v_tpl_atk := 10; v_tpl_def := 13; v_tpl_hp := 110; v_is_weapon := false;
      when 'set_wizard_nebula_boots' then v_tpl_atk := 8; v_tpl_def := 14; v_tpl_hp := 120; v_is_weapon := false;
      when 'set_dark_phantom_helm' then v_tpl_atk := 10; v_tpl_def := 18; v_tpl_hp := 160; v_is_weapon := false;
      when 'set_dark_phantom_armor' then v_tpl_atk := 12; v_tpl_def := 34; v_tpl_hp := 260; v_is_weapon := false;
      when 'set_dark_phantom_cloak' then v_tpl_atk := 9; v_tpl_def := 15; v_tpl_hp := 130; v_is_weapon := false;
      when 'set_dark_phantom_gloves' then v_tpl_atk := 11; v_tpl_def := 14; v_tpl_hp := 115; v_is_weapon := false;
      when 'set_dark_phantom_boots' then v_tpl_atk := 9; v_tpl_def := 14; v_tpl_hp := 125; v_is_weapon := false;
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

    -- Phase C29/C39: 감정 완료 장비의 접두 1~5단계(affix_tier, 미지정 시 표준 2단계) 고정 스탯 합산
    -- (warding 은 C39에서 보스 피해 1~5% 감소 · 보스 타격 1~5% 증가로 전환되어 고정 DEF 가산 없음)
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
        else
          null;
      end case;

      -- Phase C34: 해당 슬롯에 감정 완료된 영웅·전설 장비 착용 시 슬롯 각성(★1~★5) 공명 보너스 합산
      v_is_hero_plus_eq := v_eq.item_id in (
        'sword_judgment', 'sword_hellfire', 'bow_abyss', 'staff_ember', 'dual_thunder',
        'helm_tomblord', 'armor_goldplate', 'wyrmscale_crest_helm',
        'wyrmscale_plate_armor', 'archwyrm_heart_aegis', 'neck_archwyrm_fang',
        'sword_oath', 'wp_elf_3', 'wp_wiz_3', 'dual_obsidian', 'ar_armor_hero', 'ar_sub_hero',
        'craft_sword_ashforged', 'craft_bow_ironwood', 'craft_staff_ashbone', 'craft_dual_fangblade',
        'craft_helm_ashguard', 'craft_armor_hellforged', 'craft_sub_boneward', 'craft_sub_ember_talisman',
        'bonecarved_greatsword', 'bonecarved_longbow', 'wraithbone_staff', 'shadowbone_twinblade',
        'ancient_skull_helm', 'ancient_bone_armor', 'cloak_abyss_veil', 'gloves_wyrm_grip',
        'boots_ash_strider', 'ring_abyss_seal',
        'sub_eclipse_grimoire', 'neck_void_sovereign', 'ring_archwyrm_ember', 'ring_void_bastion',
        'set_knight_citadel_helm', 'set_knight_citadel_armor', 'set_knight_citadel_cloak', 'set_knight_citadel_gloves',
        'set_knight_citadel_boots', 'set_elf_windstalker_helm', 'set_elf_windstalker_armor', 'set_elf_windstalker_cloak',
        'set_elf_windstalker_gloves', 'set_elf_windstalker_boots', 'set_wizard_nebula_helm', 'set_wizard_nebula_armor',
        'set_wizard_nebula_cloak', 'set_wizard_nebula_gloves', 'set_wizard_nebula_boots', 'set_dark_phantom_helm',
        'set_dark_phantom_armor', 'set_dark_phantom_cloak', 'set_dark_phantom_gloves', 'set_dark_phantom_boots',
        'neck_bone_talisman', 'neck_starlight_medallion', 'ring_blood_oath', 'cloak_wyrmwing_shroud',
        'gloves_shadow_gauntlet', 'boots_wyrmscale_greaves'
      );
      if v_is_hero_plus_eq and v_eq.equip_slot is not null then
        v_slot_star := greatest(0, least(5, coalesce((v_slot_awakenings->>v_eq.equip_slot)::int, 0)));
        if v_slot_star > 0 then
          if v_eq.equip_slot = 'weapon' then
            v_atk := v_atk + (array[4, 9, 15, 22, 30])[v_slot_star];
            v_max_hp := v_max_hp + (array[25, 55, 90, 130, 180])[v_slot_star];
          elsif v_eq.equip_slot in ('helm', 'armor', 'sub') then
            v_atk := v_atk + (array[1, 2, 3, 5, 7])[v_slot_star];
            v_def := v_def + (array[3, 6, 10, 15, 21])[v_slot_star];
            v_max_hp := v_max_hp + (array[40, 85, 140, 205, 280])[v_slot_star];
          elsif v_eq.equip_slot in ('cloak', 'gloves', 'boots') then
            v_atk := v_atk + (array[1, 2, 4, 6, 9])[v_slot_star];
            v_def := v_def + (array[2, 4, 7, 11, 15])[v_slot_star];
            v_max_hp := v_max_hp + (array[30, 65, 105, 155, 215])[v_slot_star];
          elsif v_eq.equip_slot in ('ring1', 'ring2', 'necklace') then
            v_atk := v_atk + (array[2, 4, 7, 10, 14])[v_slot_star];
            v_def := v_def + (array[1, 2, 4, 6, 9])[v_slot_star];
            v_max_hp := v_max_hp + (array[25, 55, 90, 135, 190])[v_slot_star];
          end if;
        end if;
      end if;

      -- Phase C48: 감정 완료된 5부위(helm/armor/cloak/gloves/boots) 직업 전용 세트 착용 개수 집계
      if v_eq.equip_slot in ('helm', 'armor', 'cloak', 'gloves', 'boots')
         and not (v_eq.equip_slot = any(v_seen_set_slots)) then
        if v_eq.item_id = ('set_knight_citadel_' || v_eq.equip_slot) then
          v_set_knight_cnt := v_set_knight_cnt + 1;
          v_seen_set_slots := array_append(v_seen_set_slots, v_eq.equip_slot);
        elsif v_eq.item_id = ('set_elf_windstalker_' || v_eq.equip_slot) then
          v_set_elf_cnt := v_set_elf_cnt + 1;
          v_seen_set_slots := array_append(v_seen_set_slots, v_eq.equip_slot);
        elsif v_eq.item_id = ('set_wizard_nebula_' || v_eq.equip_slot) then
          v_set_wizard_cnt := v_set_wizard_cnt + 1;
          v_seen_set_slots := array_append(v_seen_set_slots, v_eq.equip_slot);
        elsif v_eq.item_id = ('set_dark_phantom_' || v_eq.equip_slot) then
          v_set_dark_cnt := v_set_dark_cnt + 1;
          v_seen_set_slots := array_append(v_seen_set_slots, v_eq.equip_slot);
        end if;
      end if;
    end if;
  end loop;

  -- Phase C48: 4직업 전용 5부위 세트 고정 정수 스탯(ATK / DEF / MaxHP) 합산 (equipSets.js 1:1 일치)
  if v_set_knight_cnt >= 2 then
    v_def := v_def + 18;
    v_max_hp := v_max_hp + 240;
  end if;
  if v_set_knight_cnt >= 5 then
    v_atk := v_atk + 10;
    v_def := v_def + 8;
  end if;

  if v_set_elf_cnt >= 2 then
    v_atk := v_atk + 12;
  end if;
  if v_set_elf_cnt >= 5 then
    v_max_hp := v_max_hp + 120;
  end if;

  if v_set_wizard_cnt >= 2 then
    v_atk := v_atk + 13;
  end if;
  if v_set_wizard_cnt >= 5 then
    v_max_hp := v_max_hp + 140;
  end if;

  if v_set_dark_cnt >= 2 then
    v_atk := v_atk + 13;
  end if;
  if v_set_dark_cnt >= 5 then
    v_atk := v_atk + 9;
  end if;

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

        when 'helm_tomblord', 'armor_goldplate', 'wyrmscale_crest_helm', 'wyrmscale_plate_armor', 'archwyrm_heart_aegis',
             'sub_eclipse_grimoire', 'set_knight_citadel_helm', 'set_knight_citadel_armor', 'set_elf_windstalker_helm', 'set_elf_windstalker_armor', 'set_wizard_nebula_helm', 'set_wizard_nebula_armor', 'set_dark_phantom_helm', 'set_dark_phantom_armor' then
          v_col_role := 'armor_core'; v_col_rarity := 'legend';
        when 'ar_armor_hero', 'ar_sub_hero', 'craft_helm_ashguard', 'craft_armor_hellforged',
             'craft_sub_boneward', 'craft_sub_ember_talisman', 'ancient_skull_helm', 'ancient_bone_armor' then
          v_col_role := 'armor_core'; v_col_rarity := 'unique';
        when 'helm_warden', 'armor_warden', 'sub_ironwall_buckler', 'sub_whisper_ward' then
          v_col_role := 'armor_core'; v_col_rarity := 'rare';
        when 'ar_helm_1', 'ar_elfcap_1', 'ar_hood_1', 'ar_mask_1',
             'ar_chain_1', 'ar_tunic_1', 'ar_robe_1', 'ar_leather_1', 'ar_shield_1' then
          v_col_role := 'armor_core'; v_col_rarity := 'common';

        when 'set_knight_citadel_cloak', 'set_knight_citadel_gloves', 'set_knight_citadel_boots', 'set_elf_windstalker_cloak', 'set_elf_windstalker_gloves', 'set_elf_windstalker_boots', 'set_wizard_nebula_cloak', 'set_wizard_nebula_gloves', 'set_wizard_nebula_boots', 'set_dark_phantom_cloak', 'set_dark_phantom_gloves', 'set_dark_phantom_boots' then
          v_col_role := 'armor_aux'; v_col_rarity := 'legend';
        when 'cloak_abyss_veil', 'gloves_wyrm_grip', 'boots_ash_strider', 'cloak_wyrmwing_shroud', 'gloves_shadow_gauntlet', 'boots_wyrmscale_greaves' then
          v_col_role := 'armor_aux'; v_col_rarity := 'unique';
        when 'cloak_ward', 'gloves_warden', 'boots_warden' then
          v_col_role := 'armor_aux'; v_col_rarity := 'rare';
        when 'ar_cloak_1', 'ar_mcloak_1', 'ar_boots_1', 'ar_gloves_1' then
          v_col_role := 'armor_aux'; v_col_rarity := 'common';

        when 'neck_archwyrm_fang', 'neck_void_sovereign', 'ring_archwyrm_ember', 'ring_void_bastion' then
          v_col_role := 'accessory'; v_col_rarity := 'legend';
        when 'ring_abyss_seal', 'neck_bone_talisman', 'neck_starlight_medallion', 'ring_blood_oath' then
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
    if v_col_valid_cnt >= 160 then
      v_atk := v_atk + 5;
      v_def := v_def + 5;
      v_max_hp := v_max_hp + 140;
    end if;
    if v_col_valid_cnt >= 194 then
      v_atk := v_atk + 7;
      v_def := v_def + 7;
      v_max_hp := v_max_hp + 200;
    end if;
  end if;

  -- Phase C34: 고대 유물 4종 각인 단계(0..10) 및 공명 마일스톤(10/20/30/40) ATK / DEF / HP 합산
  v_r_blade := greatest(0, least(10, coalesce((v_relic_ranks->>'relic_crimson_blade')::int, 0)));
  v_r_bastion := greatest(0, least(10, coalesce((v_relic_ranks->>'relic_iron_bastion')::int, 0)));
  v_r_chalice := greatest(0, least(10, coalesce((v_relic_ranks->>'relic_arcane_chalice')::int, 0)));
  v_r_wyrm := greatest(0, least(10, coalesce((v_relic_ranks->>'relic_wyrm_sovereign')::int, 0)));
  v_total_relic_rank := v_r_blade + v_r_bastion + v_r_chalice + v_r_wyrm;

  if v_total_relic_rank > 0 then
    v_atk := v_atk + (v_r_blade * 2) + v_r_wyrm;
    v_def := v_def + (v_r_bastion * 2) + v_r_wyrm;
    v_max_hp := v_max_hp + (v_r_bastion * 45) + (v_r_wyrm * 25);

    if v_total_relic_rank >= 10 then
      v_atk := v_atk + 3;
      v_def := v_def + 3;
      v_max_hp := v_max_hp + 80;
    end if;
    if v_total_relic_rank >= 20 then
      v_atk := v_atk + 4;
      v_def := v_def + 4;
      v_max_hp := v_max_hp + 120;
    end if;
    if v_total_relic_rank >= 30 then
      v_atk := v_atk + 5;
      v_def := v_def + 5;
      v_max_hp := v_max_hp + 180;
    end if;
    if v_total_relic_rank >= 40 then
      v_atk := v_atk + 8;
      v_def := v_def + 8;
      v_max_hp := v_max_hp + 260;
    end if;
  end if;

  return query select greatest(1, v_atk), greatest(0, v_def), greatest(1, v_max_hp);
end;
$$;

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
  v_max_total_rows integer := 1150;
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
    when 'craft_set_knight_citadel_helm' then
      v_result_item_id := 'set_knight_citadel_helm';
      v_unit_result_qty := 1;
      v_unit_cronia_cost := 28000;
      v_stackable := false;
      v_equip_slot := 'helm';
      v_materials := '[{"item_id":"black_wyrm_scale","qty":8},{"item_id":"archwyrm_flame_heart","qty":1},{"item_id":"bound_abyss_crystal","qty":8},{"item_id":"star_iron","qty":4}]'::jsonb;
    when 'craft_set_knight_citadel_armor' then
      v_result_item_id := 'set_knight_citadel_armor';
      v_unit_result_qty := 1;
      v_unit_cronia_cost := 36000;
      v_stackable := false;
      v_equip_slot := 'armor';
      v_materials := '[{"item_id":"black_wyrm_scale","qty":12},{"item_id":"archwyrm_flame_heart","qty":2},{"item_id":"bound_abyss_crystal","qty":12},{"item_id":"star_iron","qty":5}]'::jsonb;
    when 'craft_set_knight_citadel_cloak' then
      v_result_item_id := 'set_knight_citadel_cloak';
      v_unit_result_qty := 1;
      v_unit_cronia_cost := 26000;
      v_stackable := false;
      v_equip_slot := 'cloak';
      v_materials := '[{"item_id":"black_wyrm_scale","qty":7},{"item_id":"archwyrm_flame_heart","qty":1},{"item_id":"bound_abyss_crystal","qty":7},{"item_id":"star_iron","qty":3}]'::jsonb;
    when 'craft_set_knight_citadel_gloves' then
      v_result_item_id := 'set_knight_citadel_gloves';
      v_unit_result_qty := 1;
      v_unit_cronia_cost := 25000;
      v_stackable := false;
      v_equip_slot := 'gloves';
      v_materials := '[{"item_id":"black_wyrm_scale","qty":7},{"item_id":"archwyrm_flame_heart","qty":1},{"item_id":"bound_abyss_crystal","qty":6},{"item_id":"star_iron","qty":3}]'::jsonb;
    when 'craft_set_knight_citadel_boots' then
      v_result_item_id := 'set_knight_citadel_boots';
      v_unit_result_qty := 1;
      v_unit_cronia_cost := 25000;
      v_stackable := false;
      v_equip_slot := 'boots';
      v_materials := '[{"item_id":"black_wyrm_scale","qty":7},{"item_id":"archwyrm_flame_heart","qty":1},{"item_id":"bound_abyss_crystal","qty":6},{"item_id":"star_iron","qty":3}]'::jsonb;
    when 'craft_set_elf_windstalker_helm' then
      v_result_item_id := 'set_elf_windstalker_helm';
      v_unit_result_qty := 1;
      v_unit_cronia_cost := 28000;
      v_stackable := false;
      v_equip_slot := 'helm';
      v_materials := '[{"item_id":"black_wyrm_scale","qty":8},{"item_id":"archwyrm_flame_heart","qty":1},{"item_id":"bound_abyss_crystal","qty":8},{"item_id":"star_iron","qty":4}]'::jsonb;
    when 'craft_set_elf_windstalker_armor' then
      v_result_item_id := 'set_elf_windstalker_armor';
      v_unit_result_qty := 1;
      v_unit_cronia_cost := 36000;
      v_stackable := false;
      v_equip_slot := 'armor';
      v_materials := '[{"item_id":"black_wyrm_scale","qty":12},{"item_id":"archwyrm_flame_heart","qty":2},{"item_id":"bound_abyss_crystal","qty":12},{"item_id":"star_iron","qty":5}]'::jsonb;
    when 'craft_set_elf_windstalker_cloak' then
      v_result_item_id := 'set_elf_windstalker_cloak';
      v_unit_result_qty := 1;
      v_unit_cronia_cost := 26000;
      v_stackable := false;
      v_equip_slot := 'cloak';
      v_materials := '[{"item_id":"black_wyrm_scale","qty":7},{"item_id":"archwyrm_flame_heart","qty":1},{"item_id":"bound_abyss_crystal","qty":7},{"item_id":"star_iron","qty":3}]'::jsonb;
    when 'craft_set_elf_windstalker_gloves' then
      v_result_item_id := 'set_elf_windstalker_gloves';
      v_unit_result_qty := 1;
      v_unit_cronia_cost := 25000;
      v_stackable := false;
      v_equip_slot := 'gloves';
      v_materials := '[{"item_id":"black_wyrm_scale","qty":7},{"item_id":"archwyrm_flame_heart","qty":1},{"item_id":"bound_abyss_crystal","qty":6},{"item_id":"star_iron","qty":3}]'::jsonb;
    when 'craft_set_elf_windstalker_boots' then
      v_result_item_id := 'set_elf_windstalker_boots';
      v_unit_result_qty := 1;
      v_unit_cronia_cost := 25000;
      v_stackable := false;
      v_equip_slot := 'boots';
      v_materials := '[{"item_id":"black_wyrm_scale","qty":7},{"item_id":"archwyrm_flame_heart","qty":1},{"item_id":"bound_abyss_crystal","qty":6},{"item_id":"star_iron","qty":3}]'::jsonb;
    when 'craft_set_wizard_nebula_helm' then
      v_result_item_id := 'set_wizard_nebula_helm';
      v_unit_result_qty := 1;
      v_unit_cronia_cost := 28000;
      v_stackable := false;
      v_equip_slot := 'helm';
      v_materials := '[{"item_id":"black_wyrm_scale","qty":8},{"item_id":"archwyrm_flame_heart","qty":1},{"item_id":"bound_abyss_crystal","qty":8},{"item_id":"star_iron","qty":4}]'::jsonb;
    when 'craft_set_wizard_nebula_armor' then
      v_result_item_id := 'set_wizard_nebula_armor';
      v_unit_result_qty := 1;
      v_unit_cronia_cost := 36000;
      v_stackable := false;
      v_equip_slot := 'armor';
      v_materials := '[{"item_id":"black_wyrm_scale","qty":12},{"item_id":"archwyrm_flame_heart","qty":2},{"item_id":"bound_abyss_crystal","qty":12},{"item_id":"star_iron","qty":5}]'::jsonb;
    when 'craft_set_wizard_nebula_cloak' then
      v_result_item_id := 'set_wizard_nebula_cloak';
      v_unit_result_qty := 1;
      v_unit_cronia_cost := 26000;
      v_stackable := false;
      v_equip_slot := 'cloak';
      v_materials := '[{"item_id":"black_wyrm_scale","qty":7},{"item_id":"archwyrm_flame_heart","qty":1},{"item_id":"bound_abyss_crystal","qty":7},{"item_id":"star_iron","qty":3}]'::jsonb;
    when 'craft_set_wizard_nebula_gloves' then
      v_result_item_id := 'set_wizard_nebula_gloves';
      v_unit_result_qty := 1;
      v_unit_cronia_cost := 25000;
      v_stackable := false;
      v_equip_slot := 'gloves';
      v_materials := '[{"item_id":"black_wyrm_scale","qty":7},{"item_id":"archwyrm_flame_heart","qty":1},{"item_id":"bound_abyss_crystal","qty":6},{"item_id":"star_iron","qty":3}]'::jsonb;
    when 'craft_set_wizard_nebula_boots' then
      v_result_item_id := 'set_wizard_nebula_boots';
      v_unit_result_qty := 1;
      v_unit_cronia_cost := 25000;
      v_stackable := false;
      v_equip_slot := 'boots';
      v_materials := '[{"item_id":"black_wyrm_scale","qty":7},{"item_id":"archwyrm_flame_heart","qty":1},{"item_id":"bound_abyss_crystal","qty":6},{"item_id":"star_iron","qty":3}]'::jsonb;
    when 'craft_set_dark_phantom_helm' then
      v_result_item_id := 'set_dark_phantom_helm';
      v_unit_result_qty := 1;
      v_unit_cronia_cost := 28000;
      v_stackable := false;
      v_equip_slot := 'helm';
      v_materials := '[{"item_id":"black_wyrm_scale","qty":8},{"item_id":"archwyrm_flame_heart","qty":1},{"item_id":"bound_abyss_crystal","qty":8},{"item_id":"star_iron","qty":4}]'::jsonb;
    when 'craft_set_dark_phantom_armor' then
      v_result_item_id := 'set_dark_phantom_armor';
      v_unit_result_qty := 1;
      v_unit_cronia_cost := 36000;
      v_stackable := false;
      v_equip_slot := 'armor';
      v_materials := '[{"item_id":"black_wyrm_scale","qty":12},{"item_id":"archwyrm_flame_heart","qty":2},{"item_id":"bound_abyss_crystal","qty":12},{"item_id":"star_iron","qty":5}]'::jsonb;
    when 'craft_set_dark_phantom_cloak' then
      v_result_item_id := 'set_dark_phantom_cloak';
      v_unit_result_qty := 1;
      v_unit_cronia_cost := 26000;
      v_stackable := false;
      v_equip_slot := 'cloak';
      v_materials := '[{"item_id":"black_wyrm_scale","qty":7},{"item_id":"archwyrm_flame_heart","qty":1},{"item_id":"bound_abyss_crystal","qty":7},{"item_id":"star_iron","qty":3}]'::jsonb;
    when 'craft_set_dark_phantom_gloves' then
      v_result_item_id := 'set_dark_phantom_gloves';
      v_unit_result_qty := 1;
      v_unit_cronia_cost := 25000;
      v_stackable := false;
      v_equip_slot := 'gloves';
      v_materials := '[{"item_id":"black_wyrm_scale","qty":7},{"item_id":"archwyrm_flame_heart","qty":1},{"item_id":"bound_abyss_crystal","qty":6},{"item_id":"star_iron","qty":3}]'::jsonb;
    when 'craft_set_dark_phantom_boots' then
      v_result_item_id := 'set_dark_phantom_boots';
      v_unit_result_qty := 1;
      v_unit_cronia_cost := 25000;
      v_stackable := false;
      v_equip_slot := 'boots';
      v_materials := '[{"item_id":"black_wyrm_scale","qty":7},{"item_id":"archwyrm_flame_heart","qty":1},{"item_id":"bound_abyss_crystal","qty":6},{"item_id":"star_iron","qty":3}]'::jsonb;
    else
      return jsonb_build_object('ok', false, 'code', 'RECIPE_NOT_FOUND', 'error', '존재하지 않는 제작 레시피입니다.');
  end case;

  if not v_stackable and p_qty > 1 then
    return jsonb_build_object(
      'ok', false,
      'code', 'NON_STACKABLE_MULTI_QTY',
      'error', '장비 아이템은 1회 1개씩만 제작할 수 있습니다.'
    );
  end if;

  v_output_qty := v_unit_result_qty * p_qty;
  v_total_cost := v_unit_cronia_cost * p_qty;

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

  if v_char.cur < v_total_cost then
    return jsonb_build_object(
      'ok', false,
      'code', 'INSUFFICIENT_CRONIA',
      'required_cur', v_total_cost,
      'current_cur', v_char.cur,
      'error', '제작 비용(크로니아)이 부족합니다.'
    );
  end if;

  for v_mat in select jsonb_array_elements(v_materials)
  loop
    v_mat_id := v_mat->>'item_id';
    v_mat_unit_qty := (v_mat->>'qty')::integer;
    v_mat_req_qty := v_mat_unit_qty * p_qty;

    select coalesce(sum(ci.qty), 0)::integer,
           count(*)::integer
      into v_mat_owned_qty, v_mat_row_cnt
      from public.character_items ci
     where ci.character_id = v_char.id
       and ci.equipped = false
       and coalesce(ci.bag_slot, 0) < 1000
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
        'error', format('제작 재료(%s)가 부족합니다. (보유 %s / 필요 %s)', v_mat_id, v_mat_owned_qty, v_mat_req_qty)
      );
    end if;

    if v_mat_owned_qty = v_mat_req_qty then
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
             and coalesce(ci2.bag_slot, 0) < 1000
             and ci2.item_id = v_mat_id
             and ci2.enhance = 0
             and ci2.equip_slot is null
             and ci2.bag_slot is not null
        ) ci;
    end if;
  end loop;

  select count(*)::integer
    into v_total_rows
    from public.character_items ci
   where ci.character_id = v_char.id;

  if v_stackable then
    select ci.id, ci.qty, ci.bag_slot
      into v_existing_out
      from public.character_items ci
     where ci.character_id = v_char.id
       and ci.equipped = false
       and coalesce(ci.bag_slot, 0) < 1000
       and ci.item_id = v_result_item_id
       and ci.enhance = 0
       and ci.equip_slot is null
     order by ci.bag_slot asc nulls last, ci.id asc
     limit 1;

    v_has_existing_out := found;

    if v_has_existing_out then
      if (v_existing_out.qty + v_output_qty) > v_max_stack then
        return jsonb_build_object(
          'ok', false,
          'code', 'STACK_CAP_EXCEEDED',
          'max_stack', v_max_stack,
          'error', '보유 한도(9,999개)를 초과하여 제작할 수 없습니다.'
        );
      end if;
    else
      if v_output_qty > v_max_stack then
        return jsonb_build_object('ok', false, 'code', 'STACK_CAP_EXCEEDED', 'max_stack', v_max_stack);
      end if;
      if (v_total_rows - v_freed_rows + 1) > v_max_total_rows then
        return jsonb_build_object('ok', false, 'code', 'INVENTORY_FULL', 'error', '인벤토리 허용 한도가 가득 찼습니다.');
      end if;

      select gs::smallint
        into v_free_slot
        from generate_series(0, 49) as gs
       where not exists (
         select 1
           from public.character_items ci
          where ci.character_id = v_char.id
            and ci.equipped = false
            and ci.bag_slot = gs::smallint
            and not (gs::smallint = any(v_freed_slots))
       )
       order by gs asc
       limit 1;

      if v_free_slot is null then
        return jsonb_build_object('ok', false, 'code', 'INVENTORY_FULL', 'error', '소모품 가방 슬롯(0~49)이 가득 찼습니다.');
      end if;
    end if;
  else
    if (v_total_rows - v_freed_rows + 1) > v_max_total_rows then
      return jsonb_build_object('ok', false, 'code', 'INVENTORY_FULL', 'error', '인벤토리 허용 한도가 가득 찼습니다.');
    end if;

    select gs::smallint
      into v_free_slot
      from generate_series(50, 199) as gs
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
      return jsonb_build_object('ok', false, 'code', 'INVENTORY_FULL', 'error', '장비 가방 슬롯(150칸)이 가득 찼습니다.');
    end if;
  end if;

  for v_mat in select jsonb_array_elements(v_materials)
  loop
    v_mat_id := v_mat->>'item_id';
    v_remain_deduct := ((v_mat->>'qty')::integer) * p_qty;

    for v_ci in
      select ci.id, ci.qty
        from public.character_items ci
       where ci.character_id = v_char.id
         and ci.equipped = false
         and coalesce(ci.bag_slot, 0) < 1000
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
      raise exception 'CRAFT_MATERIAL_DEDUCTION_MISMATCH';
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
        character_id, item_id, enhance, qty, bag_slot, equip_slot, equipped, durability, bound, affix_id, locked
      )
      values (
        v_char.id, v_result_item_id, 0, v_output_qty, v_free_slot, null, false, 100, false, null, false
      )
      returning id into v_granted_row_id;
    end if;
  else
    insert into public.character_items (
      character_id, item_id, enhance, qty, bag_slot, equip_slot, equipped, durability, bound, affix_id, locked
    )
    values (
      v_char.id, v_result_item_id, 0, 1, v_free_slot, v_equip_slot, false, 100, false, null, false
    )
    returning id into v_granted_row_id;
  end if;

  update public.characters
     set cur = cur - v_total_cost,
         updated_at = v_now
   where id = v_char.id
   returning cur into v_new_cur;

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
     and coalesce(ci.bag_slot, -1) >= 1000;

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
    'schema_version', '20270102190000_phase_c51_carbon_audit_sync',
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
    'equip_collection_max_seals', 194,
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
    'craft_recipe_count', 43,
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
    'ranking_transcendence_enabled', true,
    'equip_slot_awakening_enabled', true,
    'equip_slot_awakening_max_star', 5
  ) || jsonb_build_object(
    'abyss_rift_raid_enabled', true,
    'abyss_rift_max_tier', 6,
    'gm_abyss_rift_max_tier', 6,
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
  ) || jsonb_build_object(
    'equip_sets_enabled', true,
    'equip_set_count', 4,
    'equip_set_piece_slots', 5,
    'equip_template_count', 97,
    'character_atlas_hd_enabled', true
  );
end;
$$;

grant execute on function public.api_craft_item(text, text, integer) to anon, authenticated;
grant execute on function public.api_health() to anon, authenticated;
