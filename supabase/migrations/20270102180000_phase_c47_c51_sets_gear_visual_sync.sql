-- ============================================================================
-- 20270102180000_phase_c47_c51_sets_gear_visual_sync.sql
-- 발트라 연대기 Phase C47 ~ C51: 10슬롯 등급 공백 장비(12종) + 4직업 전용 5부위 전설 세트(20종) · 세트 효과 · 194인장 수집 도감 · 43종 단조 레시피 서버 동기화
-- - 재실행 가능한 100% 멱등(Idempotent) SQL (2회 연속 실행 시 오류 0건)
-- - 신규 테이블·컬럼 추가 0건 (코어 16 / 물리 19 테이블 상한 고정)
-- - 갱신 대상 함수 11종 (최신 C30~C46 본문 100% 보존 + 신규 장비 32종·세트 스탯·단조 20종 확장):
--   1) public.gm_resolve_item_slot(text)
--   2) public.calc_ancient_relic_power_bonus(uuid)
--   3) public.api_awaken_equipment_slot(text, text)
--   4) public.calc_character_combat_stats(uuid)
--   5) public.api_save_progress(text, jsonb)
--   6) public.api_craft_item(text, text, integer)
--   7) public.api_reforge_equip_affix(text, uuid)
--   8) public.api_register_equip_collection(text, uuid)
--   9) public.api_identify_equip(text, uuid)
--  10) public.api_gm_action(text, text, jsonb)
--  11) public.api_health()
-- - 모든 SECURITY DEFINER 함수는 SET search_path = public, extensions 고정
-- - GOWON 공유 프로젝트 내 타 앱 보호 테이블(8종)은 절대 건드리지 않음:
--   gowon_accounts, gowon_rankings, gowon_lounge_chats, gowon_monthly_entries,
--   gowon_monthly_claims, gowon_attendance_claims, user_coupons, eosa_players
-- ============================================================================

create or replace function public.gm_resolve_item_slot(p_item_id text)
returns text
language sql
immutable
set search_path = public
as $$
  select case trim(coalesce(p_item_id, ''))
    when 'red_potion' then 'consumable'
    when 'conc_potion' then 'consumable'
    when 'teleport_scroll' then 'consumable'
    when 'return_scroll' then 'consumable'
    when 'whisper_return_scroll' then 'consumable'
    when 'random_leap_scroll' then 'consumable'
    when 'weapon_scroll' then 'consumable'
    when 'armor_scroll' then 'consumable'
    when 'haste_potion' then 'consumable'
    when 'blessed_scroll' then 'consumable'
    when 'poly_scroll' then 'consumable'
    when 'tome_ironwall_roar' then 'consumable'
    when 'tome_spirit_pierce_arrow' then 'consumable'
    when 'tome_holy_light_judgment' then 'consumable'
    when 'tome_abyss_fang' then 'consumable'
    when 'soul_bond_stone' then 'consumable'
    when 'contract_ash_wolf' then 'consumable'
    when 'contract_bone_sentinel' then 'consumable'
    when 'contract_wind_spirit' then 'consumable'
    when 'contract_ember_spirit' then 'consumable'
    when 'swift_elixir' then 'consumable'
    when 'valor_draught' then 'consumable'
    when 'gale_essence' then 'consumable'
    when 'arcane_focus_tonic' then 'consumable'
    when 'form_imprint_scroll' then 'consumable'
    when 'identify_scroll' then 'consumable'
    when 'arcane_leap_scroll' then 'consumable'
    when 'ancient_dragon_relic' then 'material'
    when 'star_iron' then 'material'
    when 'ash_iron_ore' then 'material'
    when 'mutated_beast_hide' then 'material'
    when 'ancient_bone_shard' then 'material'
    when 'hellfire_ember' then 'material'
    when 'arcane_parchment_scrap' then 'material'
    when 'bound_abyss_crystal' then 'material'
    when 'abyssal_bone_shard' then 'material'
    when 'black_wyrm_scale' then 'material'
    when 'archwyrm_flame_heart' then 'material'
    when 'wp_knight_1' then 'weapon'
    when 'wp_elf_1' then 'weapon'
    when 'wp_wiz_1' then 'weapon'
    when 'wp_dark_1' then 'weapon'
    when 'wp_knight_2' then 'weapon'
    when 'wp_elf_2' then 'weapon'
    when 'wp_wiz_2' then 'weapon'
    when 'wp_dark_2' then 'weapon'
    when 'sword_oath' then 'weapon'
    when 'wp_elf_3' then 'weapon'
    when 'wp_wiz_3' then 'weapon'
    when 'dual_obsidian' then 'weapon'
    when 'sword_judgment' then 'weapon'
    when 'sword_hellfire' then 'weapon'
    when 'bow_abyss' then 'weapon'
    when 'staff_ember' then 'weapon'
    when 'dual_thunder' then 'weapon'
    when 'craft_sword_ashforged' then 'weapon'
    when 'craft_bow_ironwood' then 'weapon'
    when 'craft_staff_ashbone' then 'weapon'
    when 'craft_dual_fangblade' then 'weapon'
    when 'bonecarved_greatsword' then 'weapon'
    when 'bonecarved_longbow' then 'weapon'
    when 'wraithbone_staff' then 'weapon'
    when 'shadowbone_twinblade' then 'weapon'
    when 'ar_helm_1' then 'helm'
    when 'ar_elfcap_1' then 'helm'
    when 'ar_hood_1' then 'helm'
    when 'ar_mask_1' then 'helm'
    when 'helm_warden' then 'helm'
    when 'helm_tomblord' then 'helm'
    when 'craft_helm_ashguard' then 'helm'
    when 'ancient_skull_helm' then 'helm'
    when 'wyrmscale_crest_helm' then 'helm'
    when 'ar_chain_1' then 'armor'
    when 'ar_tunic_1' then 'armor'
    when 'ar_robe_1' then 'armor'
    when 'ar_leather_1' then 'armor'
    when 'armor_warden' then 'armor'
    when 'ar_armor_hero' then 'armor'
    when 'armor_goldplate' then 'armor'
    when 'craft_armor_hellforged' then 'armor'
    when 'ancient_bone_armor' then 'armor'
    when 'wyrmscale_plate_armor' then 'armor'
    when 'ar_shield_1' then 'sub'
    when 'ar_sub_hero' then 'sub'
    when 'craft_sub_boneward' then 'sub'
    when 'craft_sub_ember_talisman' then 'sub'
    when 'archwyrm_heart_aegis' then 'sub'
    when 'ar_cloak_1' then 'cloak'
    when 'ar_mcloak_1' then 'cloak'
    when 'cloak_ward' then 'cloak'
    when 'cloak_abyss_veil' then 'cloak'
    when 'ar_gloves_1' then 'gloves'
    when 'gloves_warden' then 'gloves'
    when 'gloves_wyrm_grip' then 'gloves'
    when 'ar_boots_1' then 'boots'
    when 'boots_warden' then 'boots'
    when 'boots_ash_strider' then 'boots'
    when 'ring_iron_oath' then 'ring'
    when 'ring_ember_ruby' then 'ring'
    when 'ring_abyss_seal' then 'ring'
    when 'neck_whisper_charm' then 'necklace'
    when 'neck_warden_pendant' then 'necklace'
    when 'neck_archwyrm_fang' then 'necklace'
    when 'sub_ironwall_buckler' then 'sub'
    when 'sub_whisper_ward' then 'sub'
    when 'sub_eclipse_grimoire' then 'sub'
    when 'neck_bone_talisman' then 'necklace'
    when 'neck_starlight_medallion' then 'necklace'
    when 'neck_void_sovereign' then 'necklace'
    when 'ring_blood_oath' then 'ring'
    when 'ring_archwyrm_ember' then 'ring'
    when 'ring_void_bastion' then 'ring'
    when 'cloak_wyrmwing_shroud' then 'cloak'
    when 'gloves_shadow_gauntlet' then 'gloves'
    when 'boots_wyrmscale_greaves' then 'boots'
    when 'set_knight_citadel_helm' then 'helm'
    when 'set_knight_citadel_armor' then 'armor'
    when 'set_knight_citadel_cloak' then 'cloak'
    when 'set_knight_citadel_gloves' then 'gloves'
    when 'set_knight_citadel_boots' then 'boots'
    when 'set_elf_windstalker_helm' then 'helm'
    when 'set_elf_windstalker_armor' then 'armor'
    when 'set_elf_windstalker_cloak' then 'cloak'
    when 'set_elf_windstalker_gloves' then 'gloves'
    when 'set_elf_windstalker_boots' then 'boots'
    when 'set_wizard_nebula_helm' then 'helm'
    when 'set_wizard_nebula_armor' then 'armor'
    when 'set_wizard_nebula_cloak' then 'cloak'
    when 'set_wizard_nebula_gloves' then 'gloves'
    when 'set_wizard_nebula_boots' then 'boots'
    when 'set_dark_phantom_helm' then 'helm'
    when 'set_dark_phantom_armor' then 'armor'
    when 'set_dark_phantom_cloak' then 'cloak'
    when 'set_dark_phantom_gloves' then 'gloves'
    when 'set_dark_phantom_boots' then 'boots'
    else null
  end;
$$;

create or replace function public.calc_ancient_relic_power_bonus(p_character_id uuid)
returns integer
language plpgsql
stable
set search_path = public
as $$
declare
  v_raw jsonb;
  v_clean jsonb;
  v_relics jsonb;
  v_slots jsonb;
  v_total_relic_rank int := 0;
  v_active_stars int := 0;
  v_eq record;
  v_star int := 0;
begin
  select c.ancient_relic
    into v_raw
    from public.characters c
   where c.id = p_character_id
   limit 1;

  if not found or v_raw is null or v_raw = '{}'::jsonb then
    return 0;
  end if;

  v_clean := public.sanitize_ancient_relic(v_raw);
  v_relics := v_clean->'relics';
  v_slots := v_clean->'slot_awakenings';

  v_total_relic_rank :=
      coalesce((v_relics->>'relic_crimson_blade')::int, 0)
    + coalesce((v_relics->>'relic_iron_bastion')::int, 0)
    + coalesce((v_relics->>'relic_arcane_chalice')::int, 0)
    + coalesce((v_relics->>'relic_wyrm_sovereign')::int, 0);

  for v_eq in
    select ci.item_id, ci.equip_slot, coalesce(ci.identified, true) as identified
      from public.character_items ci
     where ci.character_id = p_character_id
       and ci.equipped = true
  loop
    if v_eq.identified and v_eq.equip_slot is not null and v_eq.item_id in (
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
    ) then
      v_star := greatest(0, least(5, coalesce((v_slots->>v_eq.equip_slot)::int, 0)));
      v_active_stars := v_active_stars + v_star;
    end if;
  end loop;

  return (v_total_relic_rank * 35) + (v_active_stars * 60);
end;
$$;

create or replace function public.api_awaken_equipment_slot(
  p_session_token text,
  p_slot text
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_token text := trim(coalesce(p_session_token, ''));
  v_token_hash text;
  v_slot text := lower(trim(coalesce(p_slot, '')));
  v_role text := 'armor_core';
  v_now timestamptz := now();
  v_char_id uuid;
  v_char public.characters%rowtype;
  v_is_gm boolean := false;
  v_is_sanctuary_holder boolean := false;
  v_eq public.character_items%rowtype;
  v_is_hero_plus boolean := false;
  v_is_volatile boolean := false;
  v_ar jsonb;
  v_cur_star int := 0;
  v_target_star int := 1;
  v_req_enhance int := 5;
  v_cronia_cost bigint := 0;
  v_materials jsonb := '[]'::jsonb;
  v_mat jsonb;
  v_mat_id text;
  v_mat_req_qty int;
  v_mat_owned_qty int;
  v_mat_remain int;
  v_row record;
  v_st record;
  v_new_max_hp int := 240;
  v_new_hp int := 240;
  v_enhance_sum int := 0;
  v_new_power int := 120;
  v_items jsonb := '[]'::jsonb;
  v_warehouse jsonb := '[]'::jsonb;
begin
  if v_token = '' then
    return jsonb_build_object('ok', false, 'code', 'INVALID_SESSION', 'error', '세션이 유효하지 않습니다.');
  end if;

  if v_slot not in (
    'weapon', 'sub', 'helm', 'armor',
    'cloak', 'gloves', 'boots',
    'ring1', 'ring2', 'necklace'
  ) then
    return jsonb_build_object('ok', false, 'code', 'INVALID_SLOT', 'error', '유효하지 않은 장비 각성 슬롯입니다.');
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

  v_is_gm := coalesce(v_char.is_gm, false);

  if v_char.level < 60 then
    return jsonb_build_object(
      'ok', false,
      'code', 'LEVEL_TOO_LOW',
      'required_level', 60,
      'current_level', v_char.level,
      'error', 'Lv.60 만렙 달성 후 장비 각성이 해금됩니다.'
    );
  end if;

  v_ar := public.sanitize_ancient_relic(v_char.ancient_relic);
  v_cur_star := greatest(0, least(5, coalesce(((v_ar->'slot_awakenings')->>v_slot)::int, 0)));

  if v_cur_star >= 5 then
    return jsonb_build_object(
      'ok', false,
      'code', 'MAX_AWAKEN_STAR',
      'slot', v_slot,
      'current_star', v_cur_star,
      'error', '이미 최고 각성(★5)에 도달한 장비 슬롯입니다.'
    );
  end if;

  select *
    into v_eq
    from public.character_items ci
   where ci.character_id = v_char.id
     and ci.equipped = true
     and ci.equip_slot = v_slot
   limit 1
     for update;

  if not found then
    return jsonb_build_object(
      'ok', false,
      'code', 'NO_EQUIPPED_ITEM',
      'slot', v_slot,
      'error', '해당 슬롯에 감정 완료된 영웅·전설 장비를 착용해야 각성할 수 있습니다.'
    );
  end if;

  v_is_hero_plus := v_eq.item_id in (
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

  if not coalesce(v_eq.identified, true) or not v_is_hero_plus then
    return jsonb_build_object(
      'ok', false,
      'code', 'RARITY_NOT_ELIGIBLE',
      'slot', v_slot,
      'item_id', v_eq.item_id,
      'error', '해당 슬롯에 감정 완료된 영웅 또는 전설 등급 장비를 착용해야 각성할 수 있습니다.'
    );
  end if;

  v_target_star := v_cur_star + 1;
  v_is_volatile := v_eq.item_id in (
    'bonecarved_greatsword', 'bonecarved_longbow', 'wraithbone_staff',
    'shadowbone_twinblade', 'ancient_skull_helm', 'ancient_bone_armor'
  );

  v_role := case
    when v_slot = 'weapon' then 'weapon'
    when v_slot in ('helm', 'armor', 'sub') then 'armor_core'
    when v_slot in ('cloak', 'gloves', 'boots') then 'armor_aux'
    else 'accessory'
  end;

  if v_is_volatile then
    v_req_enhance := (array[3, 5, 8, 11, 14])[v_target_star];
  elsif v_role = 'weapon' then
    v_req_enhance := (array[7, 9, 12, 15, 18])[v_target_star];
  else
    v_req_enhance := (array[5, 7, 10, 12, 15])[v_target_star];
  end if;

  if coalesce(v_eq.enhance, 0) < v_req_enhance then
    return jsonb_build_object(
      'ok', false,
      'code', 'ENHANCE_TOO_LOW',
      'slot', v_slot,
      'current_enhance', coalesce(v_eq.enhance, 0),
      'required_enhance', v_req_enhance,
      'error', format('★%s 각성을 위해 착용 장비 강화 +%s 이상이 필요합니다.', v_target_star, v_req_enhance)
    );
  end if;

  if v_role = 'weapon' then
    v_cronia_cost := (array[75000, 135000, 225000, 350000, 525000]::bigint[])[v_target_star];
    v_materials := jsonb_build_array(
      jsonb_build_object('item_id', 'hellfire_ember', 'qty', (array[3, 5, 7, 10, 14])[v_target_star]),
      jsonb_build_object('item_id', 'star_iron', 'qty', (array[2, 3, 5, 7, 10])[v_target_star]),
      jsonb_build_object('item_id', 'bound_abyss_crystal', 'qty', (array[2, 3, 5, 7, 10])[v_target_star])
    );
    if v_target_star >= 3 then
      v_materials := v_materials || jsonb_build_array(
        jsonb_build_object('item_id', 'black_wyrm_scale', 'qty', (array[0, 0, 3, 5, 8])[v_target_star])
      );
    end if;
    if v_target_star >= 4 then
      v_materials := v_materials || jsonb_build_array(
        jsonb_build_object('item_id', 'archwyrm_flame_heart', 'qty', (array[0, 0, 0, 1, 2])[v_target_star])
      );
    end if;
  elsif v_role = 'armor_core' then
    v_cronia_cost := (array[60000, 110000, 180000, 280000, 420000]::bigint[])[v_target_star];
    v_materials := jsonb_build_array(
      jsonb_build_object('item_id', 'ancient_dragon_relic', 'qty', (array[2, 4, 6, 8, 11])[v_target_star]),
      jsonb_build_object('item_id', 'black_wyrm_scale', 'qty', (array[2, 3, 5, 7, 10])[v_target_star]),
      jsonb_build_object('item_id', 'bound_abyss_crystal', 'qty', (array[2, 3, 4, 6, 8])[v_target_star])
    );
    if v_target_star >= 4 then
      v_materials := v_materials || jsonb_build_array(
        jsonb_build_object('item_id', 'archwyrm_flame_heart', 'qty', 1)
      );
    end if;
  elsif v_role = 'armor_aux' then
    v_cronia_cost := (array[60000, 110000, 180000, 280000, 420000]::bigint[])[v_target_star];
    v_materials := jsonb_build_array(
      jsonb_build_object('item_id', 'abyssal_bone_shard', 'qty', (array[3, 5, 7, 9, 12])[v_target_star]),
      jsonb_build_object('item_id', 'hellfire_ember', 'qty', (array[2, 3, 5, 7, 9])[v_target_star]),
      jsonb_build_object('item_id', 'star_iron', 'qty', (array[1, 2, 3, 5, 7])[v_target_star])
    );
    if v_target_star >= 3 then
      v_materials := v_materials || jsonb_build_array(
        jsonb_build_object('item_id', 'bound_abyss_crystal', 'qty', (array[0, 0, 2, 4, 6])[v_target_star])
      );
    end if;
    if v_target_star >= 5 then
      v_materials := v_materials || jsonb_build_array(
        jsonb_build_object('item_id', 'archwyrm_flame_heart', 'qty', 1)
      );
    end if;
  else
    v_cronia_cost := (array[60000, 110000, 180000, 280000, 420000]::bigint[])[v_target_star];
    v_materials := jsonb_build_array(
      jsonb_build_object('item_id', 'star_iron', 'qty', (array[2, 3, 5, 7, 9])[v_target_star]),
      jsonb_build_object('item_id', 'ancient_dragon_relic', 'qty', (array[2, 3, 4, 6, 8])[v_target_star]),
      jsonb_build_object('item_id', 'abyssal_bone_shard', 'qty', (array[2, 3, 4, 6, 8])[v_target_star])
    );
    if v_target_star >= 3 then
      v_materials := v_materials || jsonb_build_array(
        jsonb_build_object('item_id', 'black_wyrm_scale', 'qty', (array[0, 0, 2, 4, 6])[v_target_star])
      );
    end if;
    if v_target_star >= 5 then
      v_materials := v_materials || jsonb_build_array(
        jsonb_build_object('item_id', 'archwyrm_flame_heart', 'qty', 1)
      );
    end if;
  end if;

  if v_char.cur < v_cronia_cost then
    return jsonb_build_object(
      'ok', false,
      'code', 'INSUFFICIENT_CRONIA',
      'current_cur', v_char.cur,
      'required_cur', v_cronia_cost,
      'error', '장비 각성 비용 뎅이 부족합니다.'
    );
  end if;

  for v_mat in select jsonb_array_elements(v_materials)
  loop
    v_mat_id := v_mat->>'item_id';
    v_mat_req_qty := (v_mat->>'qty')::int;
    if v_mat_req_qty <= 0 then
      continue;
    end if;

    select coalesce(sum(ci.qty), 0)::int
      into v_mat_owned_qty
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
        'error', format('장비 각성 재료(%s)가 부족합니다. (보유 %s / 필요 %s)', v_mat_id, v_mat_owned_qty, v_mat_req_qty)
      );
    end if;
  end loop;

  for v_mat in select jsonb_array_elements(v_materials)
  loop
    v_mat_id := v_mat->>'item_id';
    v_mat_remain := (v_mat->>'qty')::int;
    if v_mat_remain <= 0 then
      continue;
    end if;

    for v_row in
      select ci.id, ci.qty
        from public.character_items ci
       where ci.character_id = v_char.id
         and ci.equipped = false
         and coalesce(ci.bag_slot, 0) < 1000
         and ci.item_id = v_mat_id
         and ci.enhance = 0
         and ci.equip_slot is null
       order by ci.bag_slot asc nulls last, ci.id asc
         for update
    loop
      exit when v_mat_remain <= 0;
      if v_row.qty <= v_mat_remain then
        delete from public.character_items where id = v_row.id;
        v_mat_remain := v_mat_remain - v_row.qty;
      else
        update public.character_items
           set qty = v_row.qty - v_mat_remain
         where id = v_row.id;
        v_mat_remain := 0;
      end if;
    end loop;

    if v_mat_remain > 0 then
      raise exception 'SLOT_AWAKEN_MATERIAL_DEDUCTION_MISMATCH';
    end if;
  end loop;

  v_ar := jsonb_set(v_ar, array['slot_awakenings', v_slot], to_jsonb(v_target_star), true);

  update public.characters
     set cur = v_char.cur - v_cronia_cost,
         ancient_relic = v_ar,
         updated_at = v_now
   where id = v_char.id;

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
  v_new_max_hp := greatest(1, coalesce(v_st.max_hp, 240));
  if v_is_sanctuary_holder then
    v_new_max_hp := greatest(1, floor(v_new_max_hp::numeric * 1.03)::int);
  end if;
  v_new_hp := least(v_new_max_hp, greatest(1, coalesce(v_char.hp, v_new_max_hp)));

  select coalesce(sum(ci.enhance), 0)::int
    into v_enhance_sum
    from public.character_items ci
   where ci.character_id = v_char.id
     and ci.equipped = true;

  v_new_power := (v_char.level::int * 120) + (v_enhance_sum * 45) + public.calc_ancient_relic_power_bonus(v_char.id);

  update public.characters
     set max_hp = v_new_max_hp,
         hp = v_new_hp,
         power_score = v_new_power
   where id = v_char.id;

  insert into public.audit_log (rpc_name, actor_character_id, payload, ok)
  values (
    'api_awaken_equipment_slot',
    v_char.id,
    jsonb_build_object(
      'slot', v_slot,
      'equipped_item_id', v_eq.item_id,
      'equipped_enhance', v_eq.enhance,
      'before_star', v_cur_star,
      'after_star', v_target_star,
      'cronia_cost', v_cronia_cost,
      'materials', v_materials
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
    'server_time', v_now,
    'slot', v_slot,
    'before_star', v_cur_star,
    'new_star', v_target_star,
    'cronia_cost', v_cronia_cost,
    'cur', v_char.cur - v_cronia_cost,
    'hp', v_new_hp,
    'max_hp', v_new_max_hp,
    'power_score', v_new_power,
    'ancient_relic', v_ar,
    'items', v_items,
    'warehouse', v_warehouse
  );
end;
$$;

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
      v_max_hp := v_max_hp + 160;
    end if;
    if v_col_valid_cnt >= 194 then
      v_atk := v_atk + 6;
      v_def := v_def + 6;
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
  v_now timestamptz := now();
  v_char_id uuid;
  v_char public.characters%rowtype;
  v_is_gm boolean := false;
  v_cur_alignment int := 500;
  v_client_synced_at timestamptz := null;

  v_new_level smallint;
  v_new_exp bigint;
  v_new_cur bigint;
  v_new_warehouse_cur bigint;
  v_new_stat_points smallint;
  v_new_last_map text;
  v_new_zone_id text;
  v_cand_map text;
  v_forced_safe_town boolean := false;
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
  v_relic_power_bonus int := 0;
  v_cur_ancient_relic jsonb := '{}'::jsonb;
  v_new_ancient_relic jsonb := '{}'::jsonb;
  v_cur_earned_exp bigint := 0;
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
  v_item_affix_id text;
  v_item_identified boolean;
  v_item_random_stats jsonb;
  v_cand_rs jsonb;
  v_existing_rs_counts jsonb := '{}'::jsonb;
  v_rs_rec record;
  v_rs_sig text;
  v_rs_rem int;
  v_is_hero_plus_equip boolean;
  v_item_locked boolean;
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
     and s.expires_at > v_now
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

  v_is_gm := coalesce(v_char.is_gm, false);

  if p_patch ? 'last_synced_at' and jsonb_typeof(p_patch->'last_synced_at') = 'string' then
    begin
      v_client_synced_at := (p_patch->>'last_synced_at')::timestamptz;
    exception when others then
      v_client_synced_at := null;
    end;
  end if;

  if v_client_synced_at is not null and (p_patch ? 'items' or p_patch ? 'cur') then
    if exists (
      select 1
        from public.trades t
       where t.status in ('completed', 'done')
         and t.completed_at is not null
         and t.completed_at > v_client_synced_at
         and (
           coalesce(t.initiator_character_id, t.a_character_id) = v_char.id
           or coalesce(t.partner_character_id, t.b_character_id) = v_char.id
         )
    ) then
      return jsonb_build_object(
        'ok', false,
        'code', 'TRADE_SETTLED_RELOAD_REQUIRED',
        'error', '체결된 1:1 거래 내역을 먼저 동기화해야 합니다.',
        'server_time', v_now
      );
    end if;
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
       and g.sanctuary_holder_until > v_now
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
  v_cur_ancient_relic := public.sanitize_ancient_relic(v_char.ancient_relic);
  v_new_ancient_relic := v_cur_ancient_relic;
  v_cur_earned_exp := coalesce((v_cur_ancient_relic->>'earned_exp')::bigint, 0);

  for v_key in select jsonb_object_keys(p_patch)
  loop
    if v_key not in (
      'level', 'exp', 'cur', 'warehouse_cur',
      'last_map', 'zone_id', 'map_id', 'last_x', 'last_y', 'stat_points',
      'hp', 'max_hp', 'alignment', 'items', 'client_prefs',
      'active_companion_id', 'active_tempo_buffs', 'last_synced_at',
      'relic_earned_exp'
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
        if v_tmp_int between 1 and 60 and (v_is_gm or v_tmp_int >= v_char.level) then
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
           and (v_is_gm or (v_tmp_bigint - v_char.exp) <= 50000000) then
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

  -- Phase C34: Lv.60 만렙 초과 경험치(relic_earned_exp) 단조 비감소 갱신 (spent_exp/relics/slot_awakenings 보호)
  if p_patch ? 'relic_earned_exp' then
    begin
      if jsonb_typeof(p_patch->'relic_earned_exp') = 'number' then
        v_tmp_bigint := round((p_patch->>'relic_earned_exp')::numeric)::bigint;
        if v_tmp_bigint >= 0
           and v_tmp_bigint <= 9999999999
           and (
             v_tmp_bigint <= v_cur_earned_exp
             or (
               v_new_level >= 60
               and (v_is_gm or (v_tmp_bigint - v_cur_earned_exp) <= 50000000)
             )
           ) then
          if v_tmp_bigint > v_cur_earned_exp and v_new_level >= 60 then
            v_new_ancient_relic := jsonb_set(
              v_cur_ancient_relic,
              '{earned_exp}',
              to_jsonb(v_tmp_bigint),
              true
            );
          end if;
          v_accepted := array_append(v_accepted, 'relic_earned_exp');
        else
          v_rejected := array_append(v_rejected, 'relic_earned_exp');
        end if;
      else
        v_rejected := array_append(v_rejected, 'relic_earned_exp');
      end if;
    exception when others then
      v_rejected := array_append(v_rejected, 'relic_earned_exp');
    end;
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
            when 'form_heroic_awakening' then 60
            else 999
          end;
          if not v_is_gm and v_tb_form_req_lv > v_new_level then
            v_tb_form_id := null;
          elsif v_tb_form_req_lv > 60 then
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
               'form_valtra_archon',
               'form_heroic_awakening'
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
    if v_is_gm or ((v_cand_cur + v_cand_wh) - (v_char.cur + v_char.warehouse_cur)) <= 20000000 then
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

  if p_patch ? 'map_id' then
    if jsonb_typeof(p_patch->'map_id') = 'string' then
      v_cand_map := trim(p_patch->>'map_id');
      if v_cand_map in ('abyss_rift', 'proof_tower') then
        v_new_last_map := 'whisper_isle';
        v_new_zone_id := 'whisper_isle';
        v_new_last_x := 13;
        v_new_last_y := 14;
        v_forced_safe_town := true;
        v_accepted := array_append(v_accepted, 'map_id');
      elsif v_cand_map in (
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
        v_accepted := array_append(v_accepted, 'map_id');
      else
        v_rejected := array_append(v_rejected, 'map_id');
      end if;
    else
      v_rejected := array_append(v_rejected, 'map_id');
    end if;
  end if;

  if p_patch ? 'last_map' then
    if jsonb_typeof(p_patch->'last_map') = 'string' then
      v_cand_map := trim(p_patch->>'last_map');
      if v_cand_map in ('abyss_rift', 'proof_tower') then
        v_new_last_map := 'whisper_isle';
        v_new_zone_id := 'whisper_isle';
        v_new_last_x := 13;
        v_new_last_y := 14;
        v_forced_safe_town := true;
        v_accepted := array_append(v_accepted, 'last_map');
      elsif v_cand_map in (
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
      if v_cand_map in ('abyss_rift', 'proof_tower') then
        v_new_zone_id := 'whisper_isle';
        v_new_last_map := 'whisper_isle';
        v_new_last_x := 13;
        v_new_last_y := 14;
        v_forced_safe_town := true;
        v_accepted := array_append(v_accepted, 'zone_id');
      elsif v_cand_map in (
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
          if not v_forced_safe_town then
            v_new_last_x := v_tmp_int;
          end if;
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
          if not v_forced_safe_town then
            v_new_last_y := v_tmp_int;
          end if;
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
          values (v_char.id, v_new_alignment, v_new_alignment, v_now)
          on conflict (character_id)
          do update set
            value = excluded.value,
            alignment_score = excluded.alignment_score,
            updated_at = v_now;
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
      if v_forced_safe_town then
        v_new_client_prefs := jsonb_set(jsonb_set(v_new_client_prefs, '{x}', to_jsonb(13), true), '{y}', to_jsonb(14), true);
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

  if p_patch ? 'items' then
    begin
      if jsonb_typeof(p_patch->'items') <> 'array'
         or jsonb_array_length(p_patch->'items') > 1150 then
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
          v_item_affix_id := nullif(lower(trim(coalesce(v_elem->>'affix_id', ''))), '');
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

          if v_item_affix_id is not null and v_item_affix_id not in (
               'keen', 'fierce', 'sturdy', 'vital',
               'arcane', 'vampiric', 'avarice', 'warding'
             ) then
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
               'identify_scroll',
               'abyssal_bone_shard',
               'arcane_leap_scroll',
               'black_wyrm_scale',
               'archwyrm_flame_heart'
             )
             and (v_item_equipped or v_item_equip_slot is not null or v_item_enhance <> 0 or v_item_affix_id is not null) then
            v_items_valid := false;
            exit;
          end if;

          if not v_item_equipped and v_item_equip_slot is null and v_item_affix_id is not null then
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

          if v_item_bag_slot is not null and (v_item_bag_slot < 0 or v_item_bag_slot > 1099) then
            v_items_valid := false;
            exit;
          end if;

          if v_elem ? 'identified' and jsonb_typeof(v_elem->'identified') = 'boolean' then
            v_item_identified := (v_elem->>'identified')::boolean;
          else
            v_item_identified := true;
          end if;

          if v_item_equipped and not v_item_identified then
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
              when 'sub_ironwall_buckler' then 20
              when 'sub_whisper_ward' then 20
              when 'sub_eclipse_grimoire' then 56
              when 'neck_bone_talisman' then 40
              when 'neck_starlight_medallion' then 44
              when 'neck_void_sovereign' then 58
              when 'ring_blood_oath' then 42
              when 'ring_archwyrm_ember' then 56
              when 'ring_void_bastion' then 57
              when 'cloak_wyrmwing_shroud' then 48
              when 'gloves_shadow_gauntlet' then 43
              when 'boots_wyrmscale_greaves' then 48
              when 'set_knight_citadel_helm' then 56
              when 'set_knight_citadel_armor' then 56
              when 'set_knight_citadel_cloak' then 56
              when 'set_knight_citadel_gloves' then 56
              when 'set_knight_citadel_boots' then 56
              when 'set_elf_windstalker_helm' then 56
              when 'set_elf_windstalker_armor' then 56
              when 'set_elf_windstalker_cloak' then 56
              when 'set_elf_windstalker_gloves' then 56
              when 'set_elf_windstalker_boots' then 56
              when 'set_wizard_nebula_helm' then 56
              when 'set_wizard_nebula_armor' then 56
              when 'set_wizard_nebula_cloak' then 56
              when 'set_wizard_nebula_gloves' then 56
              when 'set_wizard_nebula_boots' then 56
              when 'set_dark_phantom_helm' then 56
              when 'set_dark_phantom_armor' then 56
              when 'set_dark_phantom_cloak' then 56
              when 'set_dark_phantom_gloves' then 56
              when 'set_dark_phantom_boots' then 56
              else 1
            end;
            if not v_is_gm and v_new_level < v_req_equip_lv then
              v_items_valid := false;
              exit;
            end if;
            if not v_is_gm and (
                 (v_item_id like 'set_knight_%' and v_char.class_id <> 'knight')
              or (v_item_id like 'set_elf_%' and v_char.class_id <> 'elf')
              or (v_item_id like 'set_wizard_%' and v_char.class_id <> 'wizard')
              or (v_item_id like 'set_dark_%' and v_char.class_id <> 'dark')
            ) then
              v_items_valid := false;
              exit;
            end if;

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
      v_existing_rs_counts := '{}'::jsonb;
      for v_rs_rec in
        select ci.item_id,
               public.sanitize_equip_random_stats(ci.random_stats, coalesce(ci.identified, true)) as clean_rs
          from public.character_items ci
         where ci.character_id = v_char.id
           and coalesce(ci.identified, true) = true
           and ci.random_stats is not null
           and ci.random_stats <> '{}'::jsonb
      loop
        if v_rs_rec.clean_rs <> '{}'::jsonb then
          v_rs_sig := v_rs_rec.item_id || '|' || v_rs_rec.clean_rs::text;
          v_existing_rs_counts := jsonb_set(
            v_existing_rs_counts,
            array[v_rs_sig],
            to_jsonb(coalesce((v_existing_rs_counts->>v_rs_sig)::int, 0) + 1),
            true
          );
        end if;
      end loop;

      delete from public.character_items where character_id = v_char.id;

      for v_elem in select jsonb_array_elements(p_patch->'items')
      loop
        v_item_id := trim(v_elem->>'item_id');
        v_item_enhance := coalesce((v_elem->>'enhance')::int, 0);
        v_item_qty := coalesce((v_elem->>'qty')::int, 1);
        v_item_equipped := coalesce((v_elem->>'equipped')::boolean, false);
        v_item_equip_slot := nullif(trim(coalesce(v_elem->>'equip_slot', '')), '');
        v_item_affix_id := nullif(lower(trim(coalesce(v_elem->>'affix_id', ''))), '');
        v_item_bag_slot := case
          when v_elem ? 'bag_slot' and jsonb_typeof(v_elem->'bag_slot') <> 'null'
            then (v_elem->>'bag_slot')::int
          else null
        end;
        v_item_durability := least(greatest(coalesce((v_elem->>'durability')::int, 100), 0), 200);
        v_item_bound := v_is_gm or coalesce((v_elem->>'bound')::boolean, false) or (v_item_id = 'bound_abyss_crystal');
        v_item_locked := case
          when (v_item_equipped or v_item_equip_slot is not null)
               and v_elem ? 'locked'
               and jsonb_typeof(v_elem->'locked') = 'boolean'
            then (v_elem->>'locked')::boolean
          else false
        end;

        v_is_hero_plus_equip := v_item_id in (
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

        if not v_item_equipped
           and v_item_equip_slot is not null
           and v_is_hero_plus_equip
           and v_elem ? 'identified'
           and jsonb_typeof(v_elem->'identified') = 'boolean'
           and (v_elem->>'identified')::boolean = false then
          v_item_identified := false;
          v_item_affix_id := null;
          v_item_random_stats := '{}'::jsonb;
        else
          v_item_identified := true;
          v_item_random_stats := '{}'::jsonb;
          if (v_item_equipped or v_item_equip_slot is not null)
             and v_elem ? 'random_stats'
             and jsonb_typeof(v_elem->'random_stats') = 'object' then
            v_cand_rs := public.sanitize_equip_random_stats(v_elem->'random_stats', true);
            if v_cand_rs <> '{}'::jsonb then
              v_rs_sig := v_item_id || '|' || v_cand_rs::text;
              v_rs_rem := coalesce((v_existing_rs_counts->>v_rs_sig)::int, 0);
              if v_rs_rem > 0 then
                v_item_random_stats := v_cand_rs;
                v_existing_rs_counts := jsonb_set(
                  v_existing_rs_counts,
                  array[v_rs_sig],
                  to_jsonb(v_rs_rem - 1),
                  true
                );
              end if;
            end if;
          end if;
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
          v_item_id,
          v_item_enhance::smallint,
          v_item_qty,
          v_item_bag_slot::smallint,
          v_item_equip_slot,
          v_item_equipped,
          v_item_durability::smallint,
          v_item_bound,
          v_item_affix_id,
          v_item_identified,
          v_item_random_stats,
          v_item_locked
        );
      end loop;

      v_accepted := array_append(v_accepted, 'items');
    else
      v_rejected := array_append(v_rejected, 'items');
    end if;
  end if;

  update public.characters
     set level = v_new_level,
         ancient_relic = v_new_ancient_relic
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

  v_relic_power_bonus := public.calc_ancient_relic_power_bonus(v_char.id);
  v_new_power_score := (v_new_level::int * 120) + (v_enhance_sum * 45) + v_relic_power_bonus;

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
         ancient_relic = v_new_ancient_relic,
         updated_at = v_now
   where id = v_char.id;

  if v_new_level <> v_char.level
     or abs((v_new_cur + v_new_warehouse_cur) - (v_char.cur + v_char.warehouse_cur)) >= 500000
     or coalesce(array_length(v_rejected, 1), 0) > 0 then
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
    'server_time', v_now,
    'accepted', to_jsonb(v_accepted),
    'rejected', to_jsonb(v_rejected),
    'server_state', jsonb_build_object(
      'is_gm', v_is_gm,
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
      'active_tempo_buffs', v_new_active_tempo_buffs,
      'equip_collection', coalesce(v_char.equip_collection, '[]'::jsonb),
      'proof_tower', coalesce(v_char.proof_tower, '{}'::jsonb),
      'ancient_relic', v_new_ancient_relic,
      'abyss_rift', public.sanitize_abyss_rift_progress(v_char.abyss_rift),
      'synced_at', v_now
    )
  );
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
      v_unit_cronia_cost := 28000;
      v_stackable := false;
      v_equip_slot := 'armor';
      v_materials := '[{"item_id":"black_wyrm_scale","qty":10},{"item_id":"star_iron","qty":5},{"item_id":"hellfire_ember","qty":4},{"item_id":"ancient_dragon_relic","qty":5}]'::jsonb;
    when 'craft_archwyrm_heart_aegis' then
      v_result_item_id := 'archwyrm_heart_aegis';
      v_unit_result_qty := 1;
      v_unit_cronia_cost := 32000;
      v_stackable := false;
      v_equip_slot := 'sub';
      v_materials := '[{"item_id":"archwyrm_flame_heart","qty":1},{"item_id":"black_wyrm_scale","qty":8},{"item_id":"star_iron","qty":6},{"item_id":"hellfire_ember","qty":5}]'::jsonb;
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
       and coalesce(ci.bag_slot, 0) < 1000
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

  if not v_target.equipped and coalesce(v_target.bag_slot, 0) >= 1000 then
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
         'wyrmscale_plate_armor', 'archwyrm_heart_aegis', 'neck_archwyrm_fang',
         'sub_eclipse_grimoire', 'neck_void_sovereign', 'ring_archwyrm_ember', 'ring_void_bastion',
         'set_knight_citadel_helm', 'set_knight_citadel_armor', 'set_knight_citadel_cloak', 'set_knight_citadel_gloves',
         'set_knight_citadel_boots', 'set_elf_windstalker_helm', 'set_elf_windstalker_armor', 'set_elf_windstalker_cloak',
         'set_elf_windstalker_gloves', 'set_elf_windstalker_boots', 'set_wizard_nebula_helm', 'set_wizard_nebula_armor',
         'set_wizard_nebula_cloak', 'set_wizard_nebula_gloves', 'set_wizard_nebula_boots', 'set_dark_phantom_helm',
         'set_dark_phantom_armor', 'set_dark_phantom_cloak', 'set_dark_phantom_gloves', 'set_dark_phantom_boots' then
      v_rarity := 'legend';
      v_cronia_cost := 500000;
      v_materials := '[{"item_id":"star_iron","qty":2},{"item_id":"hellfire_ember","qty":1}]'::jsonb;
    -- 영웅 장비 24종 (100,000 뎅 + 별철 1 + 비전 양피지 조각 3)
    when 'sword_oath', 'wp_elf_3', 'wp_wiz_3', 'dual_obsidian', 'ar_armor_hero', 'ar_sub_hero',
         'craft_sword_ashforged', 'craft_bow_ironwood', 'craft_staff_ashbone', 'craft_dual_fangblade',
         'craft_helm_ashguard', 'craft_armor_hellforged', 'craft_sub_boneward', 'craft_sub_ember_talisman',
         'bonecarved_greatsword', 'bonecarved_longbow', 'wraithbone_staff', 'shadowbone_twinblade',
         'ancient_skull_helm', 'ancient_bone_armor', 'cloak_abyss_veil', 'gloves_wyrm_grip',
         'boots_ash_strider', 'ring_abyss_seal',
         'neck_bone_talisman', 'neck_starlight_medallion', 'ring_blood_oath', 'cloak_wyrmwing_shroud',
         'gloves_shadow_gauntlet', 'boots_wyrmscale_greaves' then
      v_rarity := 'hero';
      v_cronia_cost := 100000;
      v_materials := '[{"item_id":"star_iron","qty":1},{"item_id":"arcane_parchment_scrap","qty":3}]'::jsonb;
    -- 희귀 장비 11종 (3,800 뎅 + 비전 양피지 조각 2 + 고대 해골 파편 2)
    when 'wp_knight_2', 'wp_elf_2', 'wp_wiz_2', 'wp_dark_2', 'helm_warden', 'armor_warden',
         'cloak_ward', 'gloves_warden', 'boots_warden', 'ring_ember_ruby', 'neck_warden_pendant',
         'sub_ironwall_buckler', 'sub_whisper_ward' then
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

create or replace function public.api_register_equip_collection(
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
  v_req_tier text := 'base';
  v_req_enhance int := 0;
  v_is_weapon boolean := false;
  v_is_volatile boolean := false;
  v_is_valid_equip boolean := false;
  v_collection_key text;
  v_cur_collection jsonb := '[]'::jsonb;
  v_new_collection jsonb := '[]'::jsonb;
  v_target public.character_items%rowtype;
  v_found_target boolean := false;
  v_is_sanctuary_holder boolean := false;
  v_st record;
  v_new_max_hp int;
  v_new_hp int;
  v_hp_delta int := 0;
  v_items jsonb := '[]'::jsonb;
  v_warehouse jsonb := '[]'::jsonb;
begin
  if v_token = '' then
    return jsonb_build_object('ok', false, 'code', 'INVALID_SESSION', 'error', '세션이 만료되었거나 유효하지 않습니다.');
  end if;

  if jsonb_typeof(v_target_arg) <> 'object' then
    return jsonb_build_object('ok', false, 'code', 'INVALID_TARGET', 'error', '도감 등록 대상 정보가 유효하지 않습니다.');
  end if;

  v_req_item_id := nullif(lower(trim(coalesce(v_target_arg->>'item_id', ''))), '');
  v_req_tier := lower(trim(coalesce(v_target_arg->>'tier', 'base')));
  if v_req_tier not in ('base', 'master') then
    return jsonb_build_object('ok', false, 'code', 'INVALID_TIER', 'error', '유효하지 않은 도감 각인 단계입니다.');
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
  end if;

  if v_target_arg ? 'bag_slot'
     and jsonb_typeof(v_target_arg->'bag_slot') in ('number', 'string')
     and (v_target_arg->>'bag_slot') ~ '^-?\d+$' then
    v_req_bag_slot := (v_target_arg->>'bag_slot')::smallint;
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
     order by ci.id asc
     limit 1;
    v_found_target := found;
  end if;

  -- 행 ID / bag_slot 이 어긋난 경우 해당 item_id 중 미착용·미잠금·무접두 우선·최저 강화 후보 탐색
  if not v_found_target and v_req_item_id is not null then
    select *
      into v_target
      from public.character_items ci
     where ci.character_id = v_char.id
       and ci.equipped = false
       and coalesce(ci.bag_slot, 0) < 1000
       and ci.item_id = v_req_item_id
       and coalesce(ci.locked, false) = false
       and coalesce(ci.identified, true) = true
     order by (ci.affix_id is not null or coalesce(ci.random_stats, '{}'::jsonb) <> '{}'::jsonb) asc, ci.enhance asc, ci.bag_slot asc nulls last, ci.id asc
     limit 1;
    v_found_target := found;
  end if;

  if not v_found_target then
    return jsonb_build_object(
      'ok', false,
      'code', 'ITEM_NOT_IN_BAG',
      'error', '가방에서 도감에 등록할 미착용·미잠금 장비를 찾을 수 없습니다.'
    );
  end if;

  if v_target.equipped then
    return jsonb_build_object(
      'ok', false,
      'code', 'ITEM_EQUIPPED',
      'error', '착용 중인 장비는 해제한 뒤 도감에 등록할 수 있습니다.'
    );
  end if;

  if coalesce(v_target.bag_slot, 0) >= 1000 then
    return jsonb_build_object(
      'ok', false,
      'code', 'ITEM_IN_WAREHOUSE',
      'error', '창고에 보관 중인 장비는 가방으로 꺼낸 뒤 도감에 등록할 수 있습니다.'
    );
  end if;

  if coalesce(v_target.identified, true) = false then
    return jsonb_build_object(
      'ok', false,
      'code', 'UNIDENTIFIED_EQUIP',
      'error', '미감정 장비는 [감정 주문서]로 감정을 완료한 뒤 도감에 등록할 수 있습니다.'
    );
  end if;

  if coalesce(v_target.locked, false) = true then
    return jsonb_build_object(
      'ok', false,
      'code', 'ITEM_LOCKED',
      'error', '잠금(🔒) 보호 중인 장비는 도감에 소모 등록할 수 없습니다.'
    );
  end if;

  case v_target.item_id
    when 'wp_knight_1', 'wp_elf_1', 'wp_wiz_1', 'wp_dark_1',
         'wp_knight_2', 'wp_elf_2', 'wp_wiz_2', 'wp_dark_2',
         'sword_oath', 'wp_elf_3', 'wp_wiz_3', 'dual_obsidian',
         'sword_judgment', 'sword_hellfire', 'bow_abyss', 'staff_ember', 'dual_thunder',
         'craft_sword_ashforged', 'craft_bow_ironwood', 'craft_staff_ashbone', 'craft_dual_fangblade' then
      v_is_valid_equip := true; v_is_weapon := true; v_is_volatile := false;
    when 'bonecarved_greatsword', 'bonecarved_longbow', 'wraithbone_staff', 'shadowbone_twinblade' then
      v_is_valid_equip := true; v_is_weapon := true; v_is_volatile := true;
    when 'ancient_skull_helm', 'ancient_bone_armor' then
      v_is_valid_equip := true; v_is_weapon := false; v_is_volatile := true;
    when 'ar_helm_1', 'ar_elfcap_1', 'ar_hood_1', 'ar_mask_1',
         'helm_warden', 'craft_helm_ashguard', 'helm_tomblord', 'wyrmscale_crest_helm',
         'ar_chain_1', 'ar_tunic_1', 'ar_robe_1', 'ar_leather_1',
         'armor_warden', 'craft_armor_hellforged', 'ar_armor_hero', 'armor_goldplate', 'wyrmscale_plate_armor',
         'ar_shield_1', 'craft_sub_boneward', 'craft_sub_ember_talisman', 'ar_sub_hero', 'archwyrm_heart_aegis',
         'ar_cloak_1', 'ar_mcloak_1', 'cloak_ward', 'cloak_abyss_veil',
         'ar_gloves_1', 'gloves_warden', 'gloves_wyrm_grip',
         'ar_boots_1', 'boots_warden', 'boots_ash_strider',
         'ring_iron_oath', 'ring_ember_ruby', 'ring_abyss_seal',
         'neck_whisper_charm', 'neck_warden_pendant', 'neck_archwyrm_fang',
         'sub_ironwall_buckler', 'sub_whisper_ward', 'sub_eclipse_grimoire', 'neck_bone_talisman',
         'neck_starlight_medallion', 'neck_void_sovereign', 'ring_blood_oath', 'ring_archwyrm_ember',
         'ring_void_bastion', 'cloak_wyrmwing_shroud', 'gloves_shadow_gauntlet', 'boots_wyrmscale_greaves',
         'set_knight_citadel_helm', 'set_knight_citadel_armor', 'set_knight_citadel_cloak', 'set_knight_citadel_gloves',
         'set_knight_citadel_boots', 'set_elf_windstalker_helm', 'set_elf_windstalker_armor', 'set_elf_windstalker_cloak',
         'set_elf_windstalker_gloves', 'set_elf_windstalker_boots', 'set_wizard_nebula_helm', 'set_wizard_nebula_armor',
         'set_wizard_nebula_cloak', 'set_wizard_nebula_gloves', 'set_wizard_nebula_boots', 'set_dark_phantom_helm',
         'set_dark_phantom_armor', 'set_dark_phantom_cloak', 'set_dark_phantom_gloves', 'set_dark_phantom_boots' then
      v_is_valid_equip := true; v_is_weapon := false; v_is_volatile := false;
    else
      v_is_valid_equip := false;
  end case;

  if not v_is_valid_equip then
    return jsonb_build_object(
      'ok', false,
      'code', 'NOT_EQUIPMENT',
      'item_id', v_target.item_id,
      'error', '장비 아이템만 수집 도감에 등록할 수 있습니다.'
    );
  end if;

  if v_req_tier = 'master' then
    if v_is_volatile then
      v_req_enhance := case when v_is_weapon then 3 else 2 end;
    else
      v_req_enhance := case when v_is_weapon then 7 else 5 end;
    end if;
  else
    v_req_enhance := 0;
  end if;

  if coalesce(v_target.enhance, 0) < v_req_enhance then
    return jsonb_build_object(
      'ok', false,
      'code', 'INSUFFICIENT_ENHANCE',
      'required_enhance', v_req_enhance,
      'current_enhance', coalesce(v_target.enhance, 0),
      'error', format('요구 강화 수치(+%s 이상)를 충족하지 못했습니다. (현재 +%s)', v_req_enhance, coalesce(v_target.enhance, 0))
    );
  end if;

  v_collection_key := v_target.item_id || ':' || v_req_tier;
  v_cur_collection := case
    when v_char.equip_collection is not null and jsonb_typeof(v_char.equip_collection) = 'array'
      then v_char.equip_collection
    else '[]'::jsonb
  end;

  if v_cur_collection @> to_jsonb(v_collection_key) then
    return jsonb_build_object(
      'ok', false,
      'code', 'ALREADY_REGISTERED',
      'collection_key', v_collection_key,
      'error', '이미 수집 도감에 영구 각인된 항목입니다.'
    );
  end if;

  -- 장비 1개 소모
  if coalesce(v_target.qty, 1) <= 1 then
    delete from public.character_items where id = v_target.id;
  else
    update public.character_items
       set qty = v_target.qty - 1
     where id = v_target.id;
  end if;

  select coalesce(jsonb_agg(distinct val order by val), '[]'::jsonb)
    into v_new_collection
    from (
      select lower(trim(x)) as val
        from jsonb_array_elements_text(v_cur_collection) as t(x)
      union
      select v_collection_key
    ) u;

  update public.characters
     set equip_collection = v_new_collection
   where id = v_char.id;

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
  v_hp_delta := greatest(0, v_new_max_hp - coalesce(v_char.max_hp, v_new_max_hp));
  v_new_hp := least(
    v_new_max_hp,
    greatest(1, coalesce(v_char.hp, v_new_max_hp) + case when coalesce(v_char.hp, 1) > 0 then v_hp_delta else 0 end)
  );

  update public.characters
     set equip_collection = v_new_collection,
         max_hp = v_new_max_hp,
         hp = v_new_hp,
         updated_at = v_now
   where id = v_char.id;

  insert into public.audit_log (rpc_name, actor_character_id, payload, ok)
  values (
    'api_register_equip_collection',
    v_char.id,
    jsonb_build_object(
      'consumed_row_id', v_target.id,
      'item_id', v_target.item_id,
      'tier', v_req_tier,
      'collection_key', v_collection_key,
      'consumed_enhance', v_target.enhance,
      'consumed_affix_id', v_target.affix_id,
      'required_enhance', v_req_enhance,
      'total_registered', jsonb_array_length(v_new_collection),
      'new_max_hp', v_new_max_hp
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
    'collection_key', v_collection_key,
    'item_id', v_target.item_id,
    'tier', v_req_tier,
    'required_enhance', v_req_enhance,
    'consumed_row_id', v_target.id,
    'consumed_enhance', v_target.enhance,
    'consumed_affix_id', v_target.affix_id,
    'equip_collection', v_new_collection,
    'total_registered', jsonb_array_length(v_new_collection),
    'max_hp', v_new_max_hp,
    'hp', v_new_hp,
    'cur', v_char.cur,
    'items', v_items,
    'warehouse', v_warehouse,
    'server_time', v_now
  );
end;
$$;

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
       and coalesce(ci.bag_slot, 0) < 1000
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

  if not v_target.equipped and coalesce(v_target.bag_slot, 0) >= 1000 then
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
         'wyrmscale_plate_armor', 'archwyrm_heart_aegis', 'neck_archwyrm_fang',
         'sub_eclipse_grimoire', 'neck_void_sovereign', 'ring_archwyrm_ember', 'ring_void_bastion',
         'set_knight_citadel_helm', 'set_knight_citadel_armor', 'set_knight_citadel_cloak', 'set_knight_citadel_gloves',
         'set_knight_citadel_boots', 'set_elf_windstalker_helm', 'set_elf_windstalker_armor', 'set_elf_windstalker_cloak',
         'set_elf_windstalker_gloves', 'set_elf_windstalker_boots', 'set_wizard_nebula_helm', 'set_wizard_nebula_armor',
         'set_wizard_nebula_cloak', 'set_wizard_nebula_gloves', 'set_wizard_nebula_boots', 'set_dark_phantom_helm',
         'set_dark_phantom_armor', 'set_dark_phantom_cloak', 'set_dark_phantom_gloves', 'set_dark_phantom_boots' then
      v_rarity := 'legend';
    when 'sword_oath', 'wp_elf_3', 'wp_wiz_3', 'dual_obsidian', 'ar_armor_hero', 'ar_sub_hero',
         'craft_sword_ashforged', 'craft_bow_ironwood', 'craft_staff_ashbone', 'craft_dual_fangblade',
         'craft_helm_ashguard', 'craft_armor_hellforged', 'craft_sub_boneward', 'craft_sub_ember_talisman',
         'bonecarved_greatsword', 'bonecarved_longbow', 'wraithbone_staff', 'shadowbone_twinblade',
         'ancient_skull_helm', 'ancient_bone_armor', 'cloak_abyss_veil', 'gloves_wyrm_grip',
         'boots_ash_strider', 'ring_abyss_seal',
         'neck_bone_talisman', 'neck_starlight_medallion', 'ring_blood_oath', 'cloak_wyrmwing_shroud',
         'gloves_shadow_gauntlet', 'boots_wyrmscale_greaves' then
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
     and coalesce(ci.bag_slot, 0) < 1000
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
       and coalesce(ci.bag_slot, 0) < 1000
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
        if v_col_elem ~ '^[a-z0-9_]+:[a-z0-9_+]+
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
      v_ar_tier := greatest(0, least(6, coalesce((v_args->>'highest_tier')::int, (v_args->>'tier')::int, 6)));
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
      v_summary := '심연의 균열 최고 토벌 단계를 ' || v_ar_tier::text || '티어(1~' || least(6, v_ar_tier + 1)::text || '티어 입장 가능)로 설정했습니다.';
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
$$; and jsonb_array_length(v_col_arr) < 240 then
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
      v_ar_tier := greatest(0, least(6, coalesce((v_args->>'highest_tier')::int, (v_args->>'tier')::int, 6)));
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
      v_summary := '심연의 균열 최고 토벌 단계를 ' || v_ar_tier::text || '티어(1~' || least(6, v_ar_tier + 1)::text || '티어 입장 가능)로 설정했습니다.';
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
    'schema_version', '20270102180000_phase_c47_c51_sets_gear_visual_sync',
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

grant execute on function public.api_awaken_equipment_slot(text, text) to anon, authenticated;
grant execute on function public.api_save_progress(text, jsonb) to anon, authenticated;
grant execute on function public.api_craft_item(text, text, integer) to anon, authenticated;
grant execute on function public.api_reforge_equip_affix(text, uuid) to anon, authenticated;
grant execute on function public.api_register_equip_collection(text, uuid) to anon, authenticated;
grant execute on function public.api_identify_equip(text, uuid) to anon, authenticated;
grant execute on function public.api_gm_action(text, text, jsonb) to anon, authenticated;
grant execute on function public.api_health() to anon, authenticated;
