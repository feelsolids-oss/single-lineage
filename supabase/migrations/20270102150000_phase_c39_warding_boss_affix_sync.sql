-- ============================================================================
-- 20270102150000_phase_c39_warding_boss_affix_sync.sql
-- 발트라 연대기 Phase C39: 결계의(warding) 감정 접두 1~5단계 보스 공방(% 피해 감소 · % 추가 피해) 개편 동기화
-- - 재실행 가능한 100% 멱등(Idempotent) SQL (2회 연속 실행 시 오류 0건)
-- - 신규 테이블 추가 0건 (코어 16 / 물리 19 테이블 상한 고정)
-- - public.calc_character_combat_stats(uuid): C34 최신 본문 100% 보존 + warding 고정 DEF 가산 제거
--   (결계의 1~5단계가 고정 방어력 대신 보스 피해 1~5% 감소 · 보스 타격 1~5% 증가로 전환됨에 따라 클라이언트 SSOT와 1:1 일치)
-- - public.api_health(): C38 최신 본문 100% 보존 + schema_version 갱신
-- - 모든 SECURITY DEFINER 함수는 SET search_path = public, extensions 고정
-- - GOWON 공유 프로젝트 내 타 앱 보호 테이블(8종)은 절대 건드리지 않음:
--   gowon_accounts, gowon_rankings, gowon_lounge_chats, gowon_monthly_entries,
--   gowon_monthly_claims, gowon_attendance_claims, user_coupons, eosa_players
-- - 사전 백업 파일: valtra_full_20270102_151000.sql / valtra_data_only_20270102_151000.sql
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1) 내부 전투 스탯 산출 함수: public.calc_character_combat_stats(uuid)
--    - C34 본문 100% 보존 + warding 고정 DEF(+1..+3) 합산 제거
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
        'boots_ash_strider', 'ring_abyss_seal'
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

-- ----------------------------------------------------------------------------
-- 2) RPC: public.api_health() — C38 본문 100% 보존 + C39 결계의 보스 공방 옵션 개편 메타 반영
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
    'schema_version', '20270102150000_phase_c39_warding_boss_affix_sync',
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
-- 3) 실행 권한 명시적 회수·부여 및 PostgREST 스키마 캐시 리로드
-- ----------------------------------------------------------------------------
revoke all on function public.calc_character_combat_stats(uuid) from public, anon, authenticated;
revoke all on function public.api_health() from public;
grant execute on function public.api_health() to anon, authenticated;

notify pgrst, 'reload schema';
