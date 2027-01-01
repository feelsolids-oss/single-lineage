-- ============================================================================
-- 20270101214000_phase_c28_unidentified_hero_gear_and_identify_rpc.sql
-- Phase C28: 영웅 이상 미감정 드롭 · 상점 전용 감정 주문서(identify_scroll) · A안(접두 8종 유지 + 상세 부옵션 1~4줄) 서버 권위 감정 RPC
--   1) 신규 테이블 생성 0건 (코어 16 / 물리 19 테이블 상한 엄수):
--      기존 character_items, guild_warehouse_items, mail_items, trade_items 4개 테이블에
--      identified(boolean, 기본값 true) 및 random_stats(jsonb, 기본값 '{}'::jsonb) 컬럼과 JSON 객체 CHECK 제약을 멱등 확장한다.
--   2) 상점 카탈로그 32종 동기화(api_shop_buy):
--      도라의 잡화 상점에 [감정 주문서(identify_scroll, 100 뎅)] 소모품 1종을 상점 전용으로 추가한다(몬스터 드롭 없음).
--   3) 서버 권위 장비 감정 RPC(api_identify_equip):
--      캐릭터 및 아이템 행을 FOR UPDATE 잠금 후 가방의 [감정 주문서] 1장을 원자 차감하고,
--      미감정(identified = false) 영웅(unique)·전설(legend) 장비에 대해
--      ① 기존 8종 감정 접두(affix_id) 추첨 + ② 부위 그룹(무기/방어구·보조/장신구)·등급별 최소~최대 범위 내
--         중복 없는 상세 부옵션 1~4줄(영웅 1~4줄, 전설 2~4줄)을 CSPRNG로 굴려 즉시 DB에 확정 저장한다(새로고침 리세마라 원천 차단).
--   4) 상세 부옵션 리롤 유예 및 위조 차단:
--      부옵션 재감정(리롤)은 추후 엔드 콘텐츠로 유예하며, 기존 접두 재연마(api_reforge_equip_affix)는 미감정 장비를 차단하고
--      감정 완료 장비의 random_stats는 절대 변경하지 않고 보존한다. api_save_progress는 서버에 이미 확정된 random_stats 멀티셋만 허용한다.
--   5) 전 경로 영속 보존:
--      개인 창고, 결의단 공용 창고, 우편, 1:1 거래, 무인 위탁 거래소, 도감, 증명의 탑 전 RPC에서 identified · random_stats를 100% 보존한다.
--
-- [공유 Supabase 불가침 및 멱등성 선언]
-- - 타 앱 보호 테이블 8종은 조회·수정·삭제·권한 변경을 일절 수행하지 않는다.
-- - 모든 DDL/함수는 100% 멱등(ADD COLUMN IF NOT EXISTS / DROP CONSTRAINT IF EXISTS / CREATE OR REPLACE)으로 작성한다.
-- - 모든 SECURITY DEFINER 함수는 SET search_path = public, extensions 를 명시한다.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 0) 아이템 보관·이전 4개 테이블 identified / random_stats 컬럼 및 JSON 객체 CHECK 제약 확장 (멱등)
-- ----------------------------------------------------------------------------
alter table public.character_items
  add column if not exists identified boolean not null default true,
  add column if not exists random_stats jsonb not null default '{}'::jsonb;

alter table public.character_items
  drop constraint if exists character_items_random_stats_object_check;

alter table public.character_items
  add constraint character_items_random_stats_object_check
  check (jsonb_typeof(random_stats) = 'object');

alter table public.guild_warehouse_items
  add column if not exists identified boolean not null default true,
  add column if not exists random_stats jsonb not null default '{}'::jsonb;

alter table public.guild_warehouse_items
  drop constraint if exists guild_warehouse_items_random_stats_object_check;

alter table public.guild_warehouse_items
  add constraint guild_warehouse_items_random_stats_object_check
  check (jsonb_typeof(random_stats) = 'object');

alter table public.mail_items
  add column if not exists identified boolean not null default true,
  add column if not exists random_stats jsonb not null default '{}'::jsonb;

alter table public.mail_items
  drop constraint if exists mail_items_random_stats_object_check;

alter table public.mail_items
  add constraint mail_items_random_stats_object_check
  check (jsonb_typeof(random_stats) = 'object');

alter table public.trade_items
  add column if not exists identified boolean not null default true,
  add column if not exists random_stats jsonb not null default '{}'::jsonb;

alter table public.trade_items
  drop constraint if exists trade_items_random_stats_object_check;

alter table public.trade_items
  add constraint trade_items_random_stats_object_check
  check (jsonb_typeof(random_stats) = 'object');

-- ----------------------------------------------------------------------------
-- 1) 내부 전용 부옵션 JSONB 정규화·상한 클램프 함수 (최대 4줄 · 11종 허용 키 · 정수 상한 보호)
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
  v_out jsonb := '{}'::jsonb;
  v_cnt integer := 0;
  v_spec record;
  v_val integer;
begin
  if not coalesce(p_identified, true)
     or p_raw is null
     or jsonb_typeof(p_raw) <> 'object' then
    return '{}'::jsonb;
  end if;

  for v_spec in
    select k, cap
      from (
        values
          ('atk',          7,   1),
          ('def',          7,   2),
          ('bonusHp',      110, 3),
          ('bonusMp',      75,  4),
          ('critPct',      5,   5),
          ('hitPct',       4,   6),
          ('lifeOnHit',    5,   7),
          ('mpRegen',      5,   8),
          ('undeadPct',    14,  9),
          ('dengPct',      8,   10),
          ('telegraphPct', 5,   11)
      ) as t(k, cap, ord)
     order by ord asc
  loop
    exit when v_cnt >= 4;
    if p_raw ? v_spec.k and jsonb_typeof(p_raw->v_spec.k) = 'number' then
      begin
        v_val := floor((p_raw->>v_spec.k)::numeric)::int;
        if v_val > 0 then
          v_out := jsonb_set(v_out, array[v_spec.k], to_jsonb(least(v_spec.cap, v_val)), true);
          v_cnt := v_cnt + 1;
        end if;
      exception when others then
        null;
      end;
    end if;
  end loop;

  return v_out;
end;
$$;

-- ----------------------------------------------------------------------------
-- 2) calc_character_combat_stats: 감정 완료 장비의 접두 + 상세 부옵션(atk/def/bonusHp) 합산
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

    -- Phase C27 + C28: 감정 완료(identified = true) 장비만 감정 접두(affix_id) 및 상세 부옵션(random_stats) 반영
    if v_eq.identified then
      case coalesce(v_eq.affix_id, '')
        when 'fierce'  then v_atk := v_atk + 3;
        when 'sturdy'  then v_def := v_def + 3;
        when 'warding' then v_def := v_def + 1;
        else null;
      end case;

      v_clean_rs := public.sanitize_equip_random_stats(v_eq.random_stats, true);
      if v_clean_rs <> '{}'::jsonb then
        if v_clean_rs ? 'atk' then
          v_atk := v_atk + least(7, greatest(0, coalesce((v_clean_rs->>'atk')::int, 0)));
        end if;
        if v_clean_rs ? 'def' then
          v_def := v_def + least(7, greatest(0, coalesce((v_clean_rs->>'def')::int, 0)));
        end if;
        if v_clean_rs ? 'bonusHp' then
          v_max_hp := v_max_hp + least(110, greatest(0, coalesce((v_clean_rs->>'bonusHp')::int, 0)));
        end if;
      end if;
    end if;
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
-- 3) api_identify_equip: 미감정 영웅·전설 장비 서버 권위 감정 RPC (CSPRNG · 리세마라 원천 차단)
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
  v_affix_chance_bps int := 6500;
  v_affix_roll_bps int := 0;
  v_total_weight int := 0;
  v_roll_cursor numeric := 0;
  v_cand record;
  v_new_affix text := null;
  v_line_roll int := 0;
  v_target_lines int := 1;
  v_picked_keys text[] := array[]::text[];
  v_pool_keys text[] := array[]::text[];
  v_pool_mins int[] := array[]::int[];
  v_pool_maxs int[] := array[]::int[];
  v_pool_len int := 0;
  v_pick_idx int := 1;
  v_stat_key text;
  v_stat_min int;
  v_stat_max int;
  v_stat_val int;
  v_byte_offset int := 0;
  v_i int;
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
      'error', '이미 감정이 완료된 장비입니다. (상세 부옵션 리롤은 추후 엔드 콘텐츠에서 제공)'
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

  -- CSPRNG 48바이트 추출
  v_rand_bytes := extensions.gen_random_bytes(48);

  -- ① A안 기존 8종 감정 접두(affix_id) 추첨 (영웅 65% / 전설 85% + 부위별 가중치)
  v_affix_chance_bps := case when v_rarity = 'legend' then 8500 else 6500 end;
  v_u32 := (get_byte(v_rand_bytes, 0)::bigint << 24)
         + (get_byte(v_rand_bytes, 1)::bigint << 16)
         + (get_byte(v_rand_bytes, 2)::bigint << 8)
         +  get_byte(v_rand_bytes, 3)::bigint;
  v_affix_roll_bps := floor((v_u32::numeric / 4294967296.0) * 10000.0)::int;

  if v_affix_roll_bps < v_affix_chance_bps then
    select coalesce(sum(t.w), 0)::int
      into v_total_weight
      from (
        select *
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
      ) as t;

    v_u32 := (get_byte(v_rand_bytes, 4)::bigint << 24)
           + (get_byte(v_rand_bytes, 5)::bigint << 16)
           + (get_byte(v_rand_bytes, 6)::bigint << 8)
           +  get_byte(v_rand_bytes, 7)::bigint;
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
      if v_roll_cursor < 0 then
        v_new_affix := v_cand.affix_id;
        exit;
      end if;
      v_new_affix := v_cand.affix_id;
    end loop;
  end if;

  -- ② A안 상세 부옵션 줄 수(1~4줄) 추첨 (영웅: 1줄 30 / 2줄 45 / 3줄 20 / 4줄 5, 전설: 2줄 35 / 3줄 45 / 4줄 20)
  v_u32 := (get_byte(v_rand_bytes, 8)::bigint << 24)
         + (get_byte(v_rand_bytes, 9)::bigint << 16)
         + (get_byte(v_rand_bytes, 10)::bigint << 8)
         +  get_byte(v_rand_bytes, 11)::bigint;
  v_line_roll := floor((v_u32::numeric / 4294967296.0) * 100.0)::int;

  if v_rarity = 'legend' then
    if v_line_roll < 35 then
      v_target_lines := 2;
    elsif v_line_roll < 80 then
      v_target_lines := 3;
    else
      v_target_lines := 4;
    end if;
  else
    if v_line_roll < 30 then
      v_target_lines := 1;
    elsif v_line_roll < 75 then
      v_target_lines := 2;
    elsif v_line_roll < 95 then
      v_target_lines := 3;
    else
      v_target_lines := 4;
    end if;
  end if;

  -- 부위 그룹·등급별 후보 풀 적재 (src/core/equipIdentify.js RANDOM_STAT_SPECS_BY_KEY 와 1:1 일치)
  for v_cand in
    select p.k,
           case when v_rarity = 'legend' then p.l_min else p.h_min end as mn,
           case when v_rarity = 'legend' then p.l_max else p.h_max end as mx
      from (
        values
          -- weapon (8종)
          ('weapon',    'atk',          1, 4,   2, 7,   1),
          ('weapon',    'def',          1, 2,   1, 4,   2),
          ('weapon',    'bonusHp',      15, 45, 30, 80, 3),
          ('weapon',    'bonusMp',      10, 30, 20, 50, 4),
          ('weapon',    'critPct',      1, 3,   2, 5,   5),
          ('weapon',    'hitPct',       1, 2,   1, 4,   6),
          ('weapon',    'lifeOnHit',    1, 3,   2, 5,   7),
          ('weapon',    'undeadPct',    3, 8,   5, 14,  8),
          -- armor (7종)
          ('armor',     'atk',          1, 2,   1, 4,   1),
          ('armor',     'def',          1, 4,   2, 7,   2),
          ('armor',     'bonusHp',      20, 65, 40, 110, 3),
          ('armor',     'bonusMp',      10, 35, 20, 60, 4),
          ('armor',     'mpRegen',      1, 2,   1, 4,   5),
          ('armor',     'dengPct',      2, 4,   3, 6,   6),
          ('armor',     'telegraphPct', 1, 3,   2, 5,   7),
          -- accessory (10종)
          ('accessory', 'atk',          1, 3,   2, 5,   1),
          ('accessory', 'def',          1, 3,   2, 5,   2),
          ('accessory', 'bonusHp',      15, 50, 30, 90, 3),
          ('accessory', 'bonusMp',      15, 45, 25, 75, 4),
          ('accessory', 'critPct',      1, 2,   1, 4,   5),
          ('accessory', 'hitPct',       1, 2,   1, 3,   6),
          ('accessory', 'lifeOnHit',    1, 2,   1, 3,   7),
          ('accessory', 'mpRegen',      1, 3,   2, 5,   8),
          ('accessory', 'undeadPct',    2, 6,   4, 10,  9),
          ('accessory', 'dengPct',      2, 5,   3, 8,   10)
      ) as p(grp, k, h_min, h_max, l_min, l_max, ord)
     where p.grp = v_slot_group
     order by p.ord asc
  loop
    v_pool_keys := array_append(v_pool_keys, v_cand.k);
    v_pool_mins := array_append(v_pool_mins, v_cand.mn);
    v_pool_maxs := array_append(v_pool_maxs, v_cand.mx);
  end loop;

  v_pool_len := coalesce(array_length(v_pool_keys, 1), 0);
  v_target_lines := least(v_target_lines, v_pool_len, 4);

  v_byte_offset := 12;
  for v_i in 1..v_target_lines loop
    v_pool_len := coalesce(array_length(v_pool_keys, 1), 0);
    exit when v_pool_len <= 0;

    v_u32 := (get_byte(v_rand_bytes, v_byte_offset)::bigint << 24)
           + (get_byte(v_rand_bytes, v_byte_offset + 1)::bigint << 16)
           + (get_byte(v_rand_bytes, v_byte_offset + 2)::bigint << 8)
           +  get_byte(v_rand_bytes, v_byte_offset + 3)::bigint;
    v_byte_offset := v_byte_offset + 4;
    v_pick_idx := 1 + least(v_pool_len - 1, floor((v_u32::numeric / 4294967296.0) * v_pool_len::numeric)::int);

    v_stat_key := v_pool_keys[v_pick_idx];
    v_stat_min := v_pool_mins[v_pick_idx];
    v_stat_max := v_pool_maxs[v_pick_idx];

    v_u32 := (get_byte(v_rand_bytes, v_byte_offset)::bigint << 24)
           + (get_byte(v_rand_bytes, v_byte_offset + 1)::bigint << 16)
           + (get_byte(v_rand_bytes, v_byte_offset + 2)::bigint << 8)
           +  get_byte(v_rand_bytes, v_byte_offset + 3)::bigint;
    v_byte_offset := v_byte_offset + 4;

    v_stat_val := v_stat_min + least(
      greatest(0, v_stat_max - v_stat_min),
      floor((v_u32::numeric / 4294967296.0) * ((v_stat_max - v_stat_min + 1)::numeric))::int
    );
    v_random_stats := jsonb_set(v_random_stats, array[v_stat_key], to_jsonb(v_stat_val), true);
    v_picked_keys := array_append(v_picked_keys, v_stat_key);

    -- 뽑힌 후보 제거 (중복 없는 부옵션 보장)
    if v_pick_idx = 1 then
      v_pool_keys := v_pool_keys[2:v_pool_len];
      v_pool_mins := v_pool_mins[2:v_pool_len];
      v_pool_maxs := v_pool_maxs[2:v_pool_len];
    elsif v_pick_idx = v_pool_len then
      v_pool_keys := v_pool_keys[1:v_pool_len - 1];
      v_pool_mins := v_pool_mins[1:v_pool_len - 1];
      v_pool_maxs := v_pool_maxs[1:v_pool_len - 1];
    else
      v_pool_keys := v_pool_keys[1:v_pick_idx - 1] || v_pool_keys[v_pick_idx + 1:v_pool_len];
      v_pool_mins := v_pool_mins[1:v_pick_idx - 1] || v_pool_mins[v_pick_idx + 1:v_pool_len];
      v_pool_maxs := v_pool_maxs[1:v_pick_idx - 1] || v_pool_maxs[v_pick_idx + 1:v_pool_len];
    end if;
  end loop;

  v_random_stats := public.sanitize_equip_random_stats(v_random_stats, true);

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
      'random_stats', v_random_stats,
      'line_count', coalesce(array_length(v_picked_keys, 1), 0),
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
    'random_stats', v_random_stats,
    'line_count', coalesce(array_length(v_picked_keys, 1), 0),
    'scroll_remaining', greatest(0, v_scroll_owned - 1),
    'cur', v_char.cur,
    'items', v_items,
    'warehouse', v_warehouse,
    'server_time', v_now
  );
end;
$$;

-- ----------------------------------------------------------------------------
-- 4) 상점 대량 구매(api_shop_buy 32종) 및 캐릭터 조회·저장·성장·도감·재연마 RPC 동기화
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
        ('identify_scroll',       100::bigint,   true,  null::text),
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

create or replace function public.api_get_character(p_token text)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_token text := trim(coalesce(p_token, ''));
  v_token_hash text;
  v_now timestamptz := now();
  v_char record;
  v_has_active_session boolean := false;
  v_active_count int := 0;
  v_alignment int := 500;
  v_pk_count int := 0;
  v_lawful_kills int := 0;
  v_items jsonb := '[]'::jsonb;
  v_warehouse jsonb := '[]'::jsonb;
  v_guild jsonb := null;
begin
  if v_token = '' then
    return jsonb_build_object('ok', false, 'code', 'INVALID_SESSION');
  end if;

  v_token_hash := encode(extensions.digest(convert_to(v_token, 'UTF8'), 'sha256'), 'hex');

  select
    c.id,
    c.account_id,
    c.room_code,
    c.name,
    c.class_id,
    c.level,
    c.exp,
    c.cur,
    c.warehouse_cur,
    c.stat_points,
    c.last_map,
    c.zone_id,
    c.last_x,
    c.last_y,
    c.hp,
    c.max_hp,
    c.power_score,
    c.client_prefs,
    coalesce(c.unlocked_skills, '[]'::jsonb) as unlocked_skills,
    coalesce(c.unlocked_companions, '[]'::jsonb) as unlocked_companions,
    c.active_companion_id,
    coalesce(c.active_tempo_buffs, '{}'::jsonb) as active_tempo_buffs,
    coalesce(c.equip_collection, '[]'::jsonb) as equip_collection,
    coalesce(c.proof_tower, '{}'::jsonb) as proof_tower,
    c.created_at,
    c.updated_at
  into v_char
  from public.sessions s
  join public.characters c on c.id = s.character_id
  where s.token_hash = v_token_hash
    and s.expires_at > v_now
    and c.deleted_at is null
  limit 1;

  if not found then
    return jsonb_build_object('ok', false, 'code', 'INVALID_SESSION');
  end if;

  select exists (
    select 1
      from public.sessions s
     where s.character_id = v_char.id
       and s.expires_at > v_now
       and s.last_seen_at >= (v_now - interval '90 seconds')
  ) into v_has_active_session;

  if not v_has_active_session then
    perform pg_advisory_xact_lock(hashtext('valtra_room_' || v_char.room_code));

    select exists (
      select 1
        from public.sessions s
       where s.character_id = v_char.id
         and s.expires_at > v_now
         and s.last_seen_at >= (v_now - interval '90 seconds')
    ) into v_has_active_session;
  end if;

  if not v_has_active_session then
    select count(distinct s.character_id)::int
      into v_active_count
      from public.sessions s
      join public.characters c on c.id = s.character_id
     where c.room_code = v_char.room_code
       and c.deleted_at is null
       and s.expires_at > v_now
       and s.last_seen_at >= (v_now - interval '90 seconds');

    if v_active_count >= 20 then
      return jsonb_build_object(
        'ok', false,
        'code', 'ROOM_FULL',
        'active_count', v_active_count,
        'max_players', 20,
        'error', '월드 동시접속 정원(20/20명)이 가득 찼습니다.'
      );
    end if;
  end if;

  update public.sessions
     set last_seen_at = v_now
   where token_hash = v_token_hash;

  update public.characters
     set last_seen_at = v_now
   where id = v_char.id;

  if v_char.account_id is not null then
    update public.accounts
       set last_seen_at = v_now
     where id = v_char.account_id;
  end if;

  select least(1000, greatest(0, coalesce(a.alignment_score, a.value, 500))),
         coalesce(a.pk_count, 0),
         coalesce(a.lawful_kills, 0)
    into v_alignment, v_pk_count, v_lawful_kills
    from public.alignments a
   where a.character_id = v_char.id;
  v_alignment := coalesce(v_alignment, 500);
  v_pk_count := coalesce(v_pk_count, 0);
  v_lawful_kills := coalesce(v_lawful_kills, 0);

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

  select jsonb_build_object(
           'id', g.id,
           'name', g.name,
           'level', g.level,
           'rank', gm.role,
           'role', gm.role,
           'is_sanctuary_holder', (g.sanctuary_holder_until is not null and g.sanctuary_holder_until > v_now),
           'sanctuary_holder_until', g.sanctuary_holder_until
         )
    into v_guild
    from public.guild_members gm
    join public.guilds g on g.id = gm.guild_id
   where gm.character_id = v_char.id
     and gm.status = 'joined'
     and g.status = 'active'
   limit 1;

  return jsonb_build_object(
    'ok', true,
    'server_time', v_now,
    'character', jsonb_build_object(
      'id', v_char.id,
      'room_code', v_char.room_code,
      'name', v_char.name,
      'class_id', v_char.class_id,
      'level', v_char.level,
      'exp', v_char.exp,
      'cur', v_char.cur,
      'warehouse_cur', v_char.warehouse_cur,
      'stat_points', v_char.stat_points,
      'last_map', v_char.last_map,
      'zone_id', v_char.zone_id,
      'last_x', v_char.last_x,
      'last_y', v_char.last_y,
      'hp', v_char.hp,
      'max_hp', v_char.max_hp,
      'power_score', v_char.power_score,
      'client_prefs', v_char.client_prefs,
      'unlocked_skills', coalesce(v_char.unlocked_skills, '[]'::jsonb),
      'unlocked_companions', coalesce(v_char.unlocked_companions, '[]'::jsonb),
      'active_companion_id', v_char.active_companion_id,
      'active_tempo_buffs', coalesce(v_char.active_tempo_buffs, '{}'::jsonb),
      'equip_collection', coalesce(v_char.equip_collection, '[]'::jsonb),
      'proof_tower', coalesce(v_char.proof_tower, '{}'::jsonb),
      'created_at', v_char.created_at,
      'updated_at', v_char.updated_at
    ),
    'alignment', v_alignment,
    'alignment_detail', jsonb_build_object(
      'alignment_score', v_alignment,
      'tier', public.get_alignment_tier(v_alignment),
      'grade', public.get_alignment_grade5(v_alignment),
      'grade_label', public.get_alignment_grade_label(v_alignment),
      'pk_count', v_pk_count,
      'lawful_kills', v_lawful_kills
    ),
    'items', v_items,
    'warehouse', v_warehouse,
    'guild', v_guild
  );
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

  for v_key in select jsonb_object_keys(p_patch)
  loop
    if v_key not in (
      'level', 'exp', 'cur', 'warehouse_cur',
      'last_map', 'zone_id', 'last_x', 'last_y', 'stat_points',
      'hp', 'max_hp', 'alignment', 'items', 'client_prefs',
      'active_companion_id', 'active_tempo_buffs', 'last_synced_at'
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
         or jsonb_array_length(p_patch->'items') > 220 then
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

          if v_item_bag_slot is not null and (v_item_bag_slot < 0 or v_item_bag_slot > 199) then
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
              else 1
            end;
            if v_new_level < v_req_equip_lv then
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
      -- 서버에 이미 감정 확정되어 있던 (item_id || '|' || random_stats) 멀티셋 카운터 보존 (클라이언트 임의 위조·복제 차단)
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
        v_item_bound := coalesce((v_elem->>'bound')::boolean, false) or (v_item_id = 'bound_abyss_crystal');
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
          'boots_ash_strider', 'ring_abyss_seal'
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
         updated_at = v_now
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
    'server_time', v_now,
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
      'active_tempo_buffs', v_new_active_tempo_buffs,
      'equip_collection', coalesce(v_char.equip_collection, '[]'::jsonb),
      'proof_tower', coalesce(v_char.proof_tower, '{}'::jsonb),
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
             and coalesce(ci2.bag_slot, 0) < 100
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
       and coalesce(ci.bag_slot, 0) < 100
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
      from generate_series(50, 99) as gs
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

  for v_mat in select jsonb_array_elements(v_materials)
  loop
    v_mat_id := v_mat->>'item_id';
    v_remain_deduct := ((v_mat->>'qty')::integer) * p_qty;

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

create or replace function public.api_learn_skill_tome(
  p_session_token text,
  p_tome_item_id text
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
  v_tome_id text := trim(coalesce(p_tome_item_id, ''));
  v_skill_id text;
  v_req_class text;
  v_req_level integer;
  v_cur_skills jsonb;
  v_next_skills jsonb;
  v_tome_row record;
  v_items jsonb := '[]'::jsonb;
  v_warehouse jsonb := '[]'::jsonb;
begin
  if v_token = '' then
    return jsonb_build_object('ok', false, 'code', 'INVALID_SESSION', 'error', '세션이 만료되었거나 유효하지 않습니다.');
  end if;

  case v_tome_id
    when 'tome_ironwall_roar' then
      v_skill_id := 'ironwall_roar';
      v_req_class := 'knight';
      v_req_level := 32;
    when 'tome_spirit_pierce_arrow' then
      v_skill_id := 'spirit_pierce_arrow';
      v_req_class := 'elf';
      v_req_level := 32;
    when 'tome_holy_light_judgment' then
      v_skill_id := 'holy_light_judgment';
      v_req_class := 'wizard';
      v_req_level := 34;
    when 'tome_abyss_fang' then
      v_skill_id := 'abyss_fang';
      v_req_class := 'dark';
      v_req_level := 32;
    else
      return jsonb_build_object('ok', false, 'code', 'INVALID_TOME', 'error', '유효하지 않은 비전 각인서입니다.');
  end case;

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

  v_cur_skills := case
    when v_char.unlocked_skills is not null and jsonb_typeof(v_char.unlocked_skills) = 'array'
      then v_char.unlocked_skills
    else '[]'::jsonb
  end;

  if v_cur_skills @> to_jsonb(v_skill_id) then
    return jsonb_build_object(
      'ok', false,
      'code', 'ALREADY_LEARNED',
      'skill_id', v_skill_id,
      'unlocked_skills', v_cur_skills,
      'error', '이미 습득한 상위 스킬입니다.'
    );
  end if;

  if v_char.class_id <> v_req_class then
    return jsonb_build_object(
      'ok', false,
      'code', 'CLASS_MISMATCH',
      'required_class', v_req_class,
      'current_class', v_char.class_id,
      'error', '현재 캐릭터 직업과 일치하지 않는 비전 각인서입니다.'
    );
  end if;

  if v_char.level < v_req_level then
    return jsonb_build_object(
      'ok', false,
      'code', 'LEVEL_TOO_LOW',
      'required_level', v_req_level,
      'current_level', v_char.level,
      'error', format('요구 레벨(Lv.%s)을 달성해야 습득할 수 있습니다.', v_req_level)
    );
  end if;

  select ci.id, ci.qty
    into v_tome_row
    from public.character_items ci
   where ci.character_id = v_char.id
     and ci.equipped = false
     and coalesce(ci.bag_slot, 0) < 100
     and ci.item_id = v_tome_id
     and ci.qty >= 1
   order by ci.bag_slot asc nulls last, ci.id asc
   limit 1;

  if not found then
    return jsonb_build_object(
      'ok', false,
      'code', 'TOME_NOT_OWNED',
      'tome_item_id', v_tome_id,
      'error', '가방에 해당 비전 각인서를 보유하고 있지 않습니다.'
    );
  end if;

  if v_tome_row.qty <= 1 then
    delete from public.character_items where id = v_tome_row.id;
  else
    update public.character_items
       set qty = v_tome_row.qty - 1
     where id = v_tome_row.id;
  end if;

  v_next_skills := v_cur_skills || jsonb_build_array(v_skill_id);

  update public.characters
     set unlocked_skills = v_next_skills,
         updated_at = v_now
   where id = v_char.id;

  insert into public.audit_log (rpc_name, actor_character_id, payload, ok)
  values (
    'api_learn_skill_tome',
    v_char.id,
    jsonb_build_object(
      'tome_item_id', v_tome_id,
      'skill_id', v_skill_id,
      'class_id', v_char.class_id,
      'level', v_char.level,
      'unlocked_skills', v_next_skills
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
    'tome_item_id', v_tome_id,
    'skill_id', v_skill_id,
    'unlocked_skills', v_next_skills,
    'cur', v_char.cur,
    'items', v_items,
    'warehouse', v_warehouse,
    'server_time', v_now
  );
end;
$$;

create or replace function public.api_unlock_companion(
  p_session_token text,
  p_contract_item_id text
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
  v_contract_id text := trim(coalesce(p_contract_item_id, ''));
  v_companion_id text;
  v_cur_companions jsonb;
  v_next_companions jsonb;
  v_next_active_companion text;
  v_contract_row record;
  v_items jsonb := '[]'::jsonb;
  v_warehouse jsonb := '[]'::jsonb;
begin
  if v_token = '' then
    return jsonb_build_object(
      'ok', false,
      'code', 'INVALID_SESSION',
      'error', '세션이 만료되었거나 유효하지 않습니다.'
    );
  end if;

  case v_contract_id
    when 'contract_ash_wolf' then
      v_companion_id := 'ash_wolf_familiar';
    when 'contract_bone_sentinel' then
      v_companion_id := 'abyss_bone_sentinel';
    when 'contract_wind_spirit' then
      v_companion_id := 'verdant_wind_spirit';
    when 'contract_ember_spirit' then
      v_companion_id := 'hellfire_ember_spirit';
    else
      return jsonb_build_object(
        'ok', false,
        'code', 'INVALID_CONTRACT',
        'error', '유효하지 않은 동행 계약석입니다.'
      );
  end case;

  v_token_hash := encode(extensions.digest(convert_to(v_token, 'UTF8'), 'sha256'), 'hex');

  select s.character_id
    into v_char_id
    from public.sessions s
   where s.token_hash = v_token_hash
     and s.expires_at > v_now
   limit 1;

  if v_char_id is null then
    return jsonb_build_object(
      'ok', false,
      'code', 'INVALID_SESSION',
      'error', '세션이 만료되었거나 유효하지 않습니다.'
    );
  end if;

  select *
    into v_char
    from public.characters c
   where c.id = v_char_id
     and c.deleted_at is null
     for update;

  if not found then
    return jsonb_build_object(
      'ok', false,
      'code', 'INVALID_SESSION',
      'error', '캐릭터를 찾을 수 없습니다.'
    );
  end if;

  perform 1
    from public.character_items ci
   where ci.character_id = v_char.id
   order by ci.id asc
     for update;

  v_cur_companions := case
    when v_char.unlocked_companions is not null and jsonb_typeof(v_char.unlocked_companions) = 'array'
      then v_char.unlocked_companions
    else '[]'::jsonb
  end;

  if v_cur_companions @> to_jsonb(v_companion_id) then
    return jsonb_build_object(
      'ok', false,
      'code', 'ALREADY_UNLOCKED',
      'contract_item_id', v_contract_id,
      'companion_id', v_companion_id,
      'unlocked_companions', v_cur_companions,
      'active_companion_id', v_char.active_companion_id,
      'error', '이미 계약이 체결된 동행체입니다. 계약석이 소모되지 않았습니다.'
    );
  end if;

  select ci.id, ci.qty
    into v_contract_row
    from public.character_items ci
   where ci.character_id = v_char.id
     and ci.equipped = false
     and coalesce(ci.bag_slot, 0) < 100
     and ci.item_id = v_contract_id
     and ci.qty >= 1
   order by ci.bag_slot asc nulls last, ci.id asc
   limit 1;

  if not found then
    return jsonb_build_object(
      'ok', false,
      'code', 'CONTRACT_NOT_OWNED',
      'contract_item_id', v_contract_id,
      'companion_id', v_companion_id,
      'error', '가방에 해당 동행 계약석을 보유하고 있지 않습니다.'
    );
  end if;

  if v_contract_row.qty <= 1 then
    delete from public.character_items where id = v_contract_row.id;
  else
    update public.character_items
       set qty = v_contract_row.qty - 1
     where id = v_contract_row.id;
  end if;

  v_next_companions := v_cur_companions || jsonb_build_array(v_companion_id);
  v_next_active_companion := coalesce(v_char.active_companion_id, v_companion_id);

  update public.characters
     set unlocked_companions = v_next_companions,
         active_companion_id = v_next_active_companion,
         updated_at = v_now
   where id = v_char.id;

  insert into public.audit_log (rpc_name, actor_character_id, payload, ok)
  values (
    'api_unlock_companion',
    v_char.id,
    jsonb_build_object(
      'contract_item_id', v_contract_id,
      'companion_id', v_companion_id,
      'unlocked_companions', v_next_companions,
      'active_companion_id', v_next_active_companion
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
    'contract_item_id', v_contract_id,
    'companion_id', v_companion_id,
    'unlocked_companions', v_next_companions,
    'active_companion_id', v_next_active_companion,
    'cur', v_char.cur,
    'items', v_items,
    'warehouse', v_warehouse,
    'server_time', v_now
  );
end;
$$;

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
  v_char_id uuid;
  v_char public.characters%rowtype;
  v_stage int := coalesce(p_stage, 0);
  v_elapsed int := coalesce(p_elapsed_ms, 0);
  v_time_limit_ms int := 75000;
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
  v_reward_cur bigint := 0;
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

  if v_stage < 1 or v_stage > 20 then
    return jsonb_build_object('ok', false, 'code', 'INVALID_STAGE', 'error', '유효하지 않은 증명의 탑 단계(1~20단계)입니다.');
  end if;

  v_time_limit_ms := case
    when v_stage <= 5 then 75000
    when v_stage <= 10 then 80000
    when v_stage <= 15 then 85000
    when v_stage <= 18 then 90000
    when v_stage = 19 then 95000
    else 105000
  end;

  if v_elapsed < 2500 or v_elapsed > v_time_limit_ms + 2500 then
    return jsonb_build_object(
      'ok', false,
      'code', 'INVALID_ELAPSED_TIME',
      'error', '유효하지 않은 클리어 기록이거나 제한시간을 초과했습니다.'
    );
  end if;
  v_elapsed := least(v_elapsed, v_time_limit_ms);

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

  if v_char.level < 20 then
    return jsonb_build_object(
      'ok', false,
      'code', 'LEVEL_TOO_LOW',
      'error', '증명의 탑은 Lv.20 이상 영웅부터 정산할 수 있습니다.'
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

  v_highest := greatest(0, least(20, coalesce((v_pt->>'highest_stage')::int, 0)));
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

  v_is_first_clear := not (v_claimed @> to_jsonb(v_stage));

  if v_is_first_clear then
    case v_stage
      when 1 then
        v_reward_cur := 15000;
        v_reward_items := '[{"item_id":"bound_abyss_crystal","qty":2}]'::jsonb;
      when 2 then
        v_reward_cur := 20000;
        v_reward_items := '[{"item_id":"star_iron","qty":2},{"item_id":"bound_abyss_crystal","qty":2}]'::jsonb;
      when 3 then
        v_reward_cur := 26000;
        v_reward_items := '[{"item_id":"soul_bond_stone","qty":3},{"item_id":"bound_abyss_crystal","qty":3}]'::jsonb;
      when 4 then
        v_reward_cur := 34000;
        v_reward_items := '[{"item_id":"blessed_scroll","qty":1},{"item_id":"star_iron","qty":3}]'::jsonb;
      when 5 then
        v_reward_cur := 45000;
        v_reward_items := '[{"item_id":"blessed_scroll","qty":2},{"item_id":"bound_abyss_crystal","qty":4},{"item_id":"star_iron","qty":3}]'::jsonb;
      when 6 then
        v_reward_cur := 55000;
        v_reward_items := '[{"item_id":"hellfire_ember","qty":4},{"item_id":"bound_abyss_crystal","qty":5}]'::jsonb;
      when 7 then
        v_reward_cur := 66000;
        v_reward_items := '[{"item_id":"abyssal_bone_shard","qty":3},{"item_id":"bound_abyss_crystal","qty":5}]'::jsonb;
      when 8 then
        v_reward_cur := 78000;
        v_reward_items := '[{"item_id":"blessed_scroll","qty":2},{"item_id":"soul_bond_stone","qty":4}]'::jsonb;
      when 9 then
        v_reward_cur := 90000;
        v_reward_items := '[{"item_id":"abyssal_bone_shard","qty":4},{"item_id":"bound_abyss_crystal","qty":6}]'::jsonb;
      when 10 then
        v_reward_cur := 110000;
        v_reward_items := '[{"item_id":"arcane_leap_scroll","qty":1},{"item_id":"bound_abyss_crystal","qty":8},{"item_id":"blessed_scroll","qty":2}]'::jsonb;
      when 11 then
        v_reward_cur := 125000;
        v_reward_items := '[{"item_id":"black_wyrm_scale","qty":3},{"item_id":"bound_abyss_crystal","qty":8}]'::jsonb;
      when 12 then
        v_reward_cur := 140000;
        v_reward_items := '[{"item_id":"black_wyrm_scale","qty":4},{"item_id":"blessed_scroll","qty":3}]'::jsonb;
      when 13 then
        v_reward_cur := 155000;
        v_reward_items := '[{"item_id":"bound_abyss_crystal","qty":10},{"item_id":"star_iron","qty":6}]'::jsonb;
      when 14 then
        v_reward_cur := 170000;
        v_reward_items := '[{"item_id":"black_wyrm_scale","qty":5},{"item_id":"arcane_leap_scroll","qty":1}]'::jsonb;
      when 15 then
        v_reward_cur := 200000;
        v_reward_items := '[{"item_id":"arcane_leap_scroll","qty":2},{"item_id":"archwyrm_flame_heart","qty":1},{"item_id":"bound_abyss_crystal","qty":12}]'::jsonb;
      when 16 then
        v_reward_cur := 230000;
        v_reward_items := '[{"item_id":"bound_abyss_crystal","qty":14},{"item_id":"blessed_scroll","qty":3}]'::jsonb;
      when 17 then
        v_reward_cur := 265000;
        v_reward_items := '[{"item_id":"arcane_leap_scroll","qty":2},{"item_id":"black_wyrm_scale","qty":6}]'::jsonb;
      when 18 then
        v_reward_cur := 310000;
        v_reward_items := '[{"item_id":"archwyrm_flame_heart","qty":2},{"item_id":"bound_abyss_crystal","qty":16},{"item_id":"arcane_leap_scroll","qty":2}]'::jsonb;
      when 19 then
        v_reward_cur := 380000;
        v_reward_items := '[{"item_id":"archwyrm_flame_heart","qty":2},{"item_id":"arcane_leap_scroll","qty":3},{"item_id":"bound_abyss_crystal","qty":20}]'::jsonb;
      when 20 then
        v_reward_cur := 500000;
        v_reward_items := '[{"item_id":"archwyrm_flame_heart","qty":3},{"item_id":"arcane_leap_scroll","qty":4},{"item_id":"bound_abyss_crystal","qty":25}]'::jsonb;
    end case;

    -- 신규 클리어 보급 아이템 가방 적재(기존 스택 우선 합산, 없으면 0~49 빈 슬롯 배정)
    for v_rew in
      select
        (e->>'item_id')::text as item_id,
        greatest(1, coalesce((e->>'qty')::int, 1)) as qty
      from jsonb_array_elements(v_reward_items) as e
    loop
      v_is_bound := (v_rew.item_id = 'bound_abyss_crystal');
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
          false
        );
      end if;
    end loop;

    select coalesce(jsonb_agg(x order by x), '[]'::jsonb)
      into v_new_claimed
      from (
        select distinct val::int as x
          from jsonb_array_elements_text(v_claimed || to_jsonb(v_stage)) as val
         where val ~ '^\d+$'
      ) sub;
  else
    v_new_claimed := v_claimed;
    v_reward_items := '[]'::jsonb;
    v_reward_cur := case v_stage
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
      else 20000
    end;
  end if;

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

  v_total_clears := v_total_clears + 1;
  v_pt := jsonb_build_object(
    'highest_stage', v_new_highest,
    'claimed_stages', v_new_claimed,
    'best_times', v_best_times,
    'best_highest_ms', v_best_highest_ms,
    'last_weekly_cycle', v_pt->'last_weekly_cycle',
    'total_clears', v_total_clears,
    'updated_at', v_now
  );

  v_new_cur := least(999999999::bigint, v_char.cur + v_reward_cur);

  update public.characters
     set cur = v_new_cur,
         proof_tower = v_pt,
         updated_at = v_now
   where id = v_char.id;

  if v_is_first_clear and v_stage in (10, 15, 17, 18, 19, 20) then
    v_notice_msg := left(
      '🗼 [' || v_char.name || ']님이 증명의 탑 ' || v_stage::text || '단계를 최초 돌파했습니다!',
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
    'stage', v_stage,
    'elapsed_ms', v_elapsed,
    'best_ms', v_new_best,
    'first_clear', v_is_first_clear,
    'is_new_record', v_is_new_record,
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
  v_pt jsonb := '{}'::jsonb;
  v_highest int := 0;
  v_last_cycle text := null;
  v_reward_cur bigint := 0;
  v_reward_items jsonb := '[]'::jsonb;
  v_crystal_qty int := 0;
  v_stone_qty int := 0;
  v_bless_qty int := 0;
  v_leap_qty int := 0;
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

  v_highest := greatest(0, least(20, coalesce((v_pt->>'highest_stage')::int, 0)));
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
    + (case when v_highest >= 20 then 120000 else 0 end);

  v_crystal_qty := greatest(2, floor(v_highest::numeric * 0.8)::int + (case when v_highest >= 15 then 4 else 0 end));
  v_stone_qty := greatest(2, ceil(v_highest::numeric / 3.0)::int);

  v_reward_items := jsonb_build_array(
    jsonb_build_object('item_id', 'bound_abyss_crystal', 'qty', v_crystal_qty),
    jsonb_build_object('item_id', 'soul_bond_stone', 'qty', v_stone_qty)
  );

  if v_highest >= 5 then
    v_bless_qty := case when v_highest >= 15 then 3 when v_highest >= 10 then 2 else 1 end;
    v_reward_items := v_reward_items || jsonb_build_array(
      jsonb_build_object('item_id', 'blessed_scroll', 'qty', v_bless_qty)
    );
  end if;

  if v_highest >= 12 then
    v_leap_qty := case when v_highest >= 20 then 2 else 1 end;
    v_reward_items := v_reward_items || jsonb_build_array(
      jsonb_build_object('item_id', 'arcane_leap_scroll', 'qty', v_leap_qty)
    );
  end if;

  for v_rew in
    select
      (e->>'item_id')::text as item_id,
      greatest(1, coalesce((e->>'qty')::int, 1)) as qty
    from jsonb_array_elements(v_reward_items) as e
  loop
    v_is_bound := (v_rew.item_id = 'bound_abyss_crystal');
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
  v_slot_profile text;
  v_rand_bytes bytea;
  v_rand_u32 bigint;
  v_total_weight int := 0;
  v_roll_cursor numeric;
  v_cand record;
  v_new_affix text := null;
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
      'error', '미감정 장비는 [감정 주문서]로 먼저 감정한 뒤에만 접두 재연마가 가능합니다.'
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
    -- 전설 장비 11종 (22,000 크로니아 + 별철 2 + 업화의 불씨 1)
    when 'sword_judgment', 'sword_hellfire', 'bow_abyss', 'staff_ember', 'dual_thunder',
         'helm_tomblord', 'armor_goldplate', 'wyrmscale_crest_helm',
         'wyrmscale_plate_armor', 'archwyrm_heart_aegis', 'neck_archwyrm_fang' then
      v_rarity := 'legend';
      v_cronia_cost := 22000;
      v_materials := '[{"item_id":"star_iron","qty":2},{"item_id":"hellfire_ember","qty":1}]'::jsonb;
    -- 영웅 장비 24종 (9,500 크로니아 + 별철 1 + 비전 양피지 조각 3)
    when 'sword_oath', 'wp_elf_3', 'wp_wiz_3', 'dual_obsidian', 'ar_armor_hero', 'ar_sub_hero',
         'craft_sword_ashforged', 'craft_bow_ironwood', 'craft_staff_ashbone', 'craft_dual_fangblade',
         'craft_helm_ashguard', 'craft_armor_hellforged', 'craft_sub_boneward', 'craft_sub_ember_talisman',
         'bonecarved_greatsword', 'bonecarved_longbow', 'wraithbone_staff', 'shadowbone_twinblade',
         'ancient_skull_helm', 'ancient_bone_armor', 'cloak_abyss_veil', 'gloves_wyrm_grip',
         'boots_ash_strider', 'ring_abyss_seal' then
      v_rarity := 'hero';
      v_cronia_cost := 9500;
      v_materials := '[{"item_id":"star_iron","qty":1},{"item_id":"arcane_parchment_scrap","qty":3}]'::jsonb;
    -- 희귀 장비 11종 (3,800 크로니아 + 비전 양피지 조각 2 + 고대 해골 파편 2)
    when 'wp_knight_2', 'wp_elf_2', 'wp_wiz_2', 'wp_dark_2', 'helm_warden', 'armor_warden',
         'cloak_ward', 'gloves_warden', 'boots_warden', 'ring_ember_ruby', 'neck_warden_pendant' then
      v_rarity := 'rare';
      v_cronia_cost := 3800;
      v_materials := '[{"item_id":"arcane_parchment_scrap","qty":2},{"item_id":"ancient_bone_shard","qty":2}]'::jsonb;
    -- 일반 장비 19종 (1,200 크로니아 + 잿빛 철광석 2)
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
      'error', '감정 재연마 비용(크로니아)이 부족합니다.'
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

  -- 부위별 가중치 프로필 산출 (기존 affix_id 제외 100% 비중복 추첨)
  v_prev_affix := nullif(lower(trim(coalesce(v_target.affix_id, ''))), '');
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

  v_rand_bytes := extensions.gen_random_bytes(4);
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

  update public.character_items
     set affix_id = v_new_affix
   where id = v_target.id;

  -- 장착 중 장비의 감정 옵션이 변경된 경우 서버 캐릭터 최대 HP 재산출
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
      'new_affix_id', v_new_affix,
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
    'new_affix_id', v_new_affix,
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
       and coalesce(ci.bag_slot, 0) < 100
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

  if coalesce(v_target.bag_slot, 0) >= 100 then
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
         'neck_whisper_charm', 'neck_warden_pendant', 'neck_archwyrm_fang' then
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

-- ----------------------------------------------------------------------------
-- 5) 결의단 공용 창고 · 에스크로 우편 · 1:1 거래 · 무인 위탁 거래소 identified & random_stats 무손실 보존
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
       order by coalesce(ci.locked, false) asc, ci.bag_slot asc nulls last, ci.id asc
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
    if coalesce(v_ci.locked, false) = true then
      return jsonb_build_object('ok', false, 'code', 'ITEM_LOCKED', 'error', 'ITEM_LOCKED', 'item_id', v_ci.item_id);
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
      or coalesce(v_ci.identified, true) = false
      or coalesce(v_ci.random_stats, '{}'::jsonb) <> '{}'::jsonb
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
        'identified', coalesce(v_ci.identified, true),
        'random_stats', public.sanitize_equip_random_stats(v_ci.random_stats, coalesce(v_ci.identified, true)),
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
        identified,
        random_stats,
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
        case when coalesce((v_entry->>'identified')::boolean, true) then v_clean_affix else null end,
        coalesce((v_entry->>'identified')::boolean, true),
        public.sanitize_equip_random_stats(v_entry->'random_stats', coalesce((v_entry->>'identified')::boolean, true)),
        v_caller_id,
        jsonb_build_object(
          'is_equipment', true,
          'equip_slot', nullif(v_entry->>'equip_slot', ''),
          'affix_id', case when coalesce((v_entry->>'identified')::boolean, true) then v_clean_affix else null end,
          'identified', coalesce((v_entry->>'identified')::boolean, true),
          'random_stats', public.sanitize_equip_random_stats(v_entry->'random_stats', coalesce((v_entry->>'identified')::boolean, true))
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
               'identified', coalesce(gwi.identified, true),
               'random_stats', coalesce(gwi.random_stats, '{}'::jsonb),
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
        'identified', coalesce(v_gwi.identified, true),
        'random_stats', public.sanitize_equip_random_stats(v_gwi.random_stats, coalesce(v_gwi.identified, true)),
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
          affix_id,
          identified,
          random_stats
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
          case when coalesce((v_entry->>'identified')::boolean, true) then v_clean_affix else null end,
          coalesce((v_entry->>'identified')::boolean, true),
          public.sanitize_equip_random_stats(v_entry->'random_stats', coalesce((v_entry->>'identified')::boolean, true))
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
       order by coalesce(ci.locked, false) asc, ci.bag_slot asc nulls last, ci.id asc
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
    if coalesce(v_ci.locked, false) = true then
      return jsonb_build_object('ok', false, 'code', 'ITEM_LOCKED', 'error', 'ITEM_LOCKED', 'item_id', v_ci.item_id);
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
      or coalesce(v_ci.identified, true) = false
      or coalesce(v_ci.random_stats, '{}'::jsonb) <> '{}'::jsonb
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
        'identified', coalesce(v_ci.identified, true),
        'random_stats', public.sanitize_equip_random_stats(v_ci.random_stats, coalesce(v_ci.identified, true)),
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
      identified,
      random_stats,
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
      case when coalesce((v_entry->>'identified')::boolean, true) then v_clean_affix else null end,
      coalesce((v_entry->>'identified')::boolean, true),
      public.sanitize_equip_random_stats(v_entry->'random_stats', coalesce((v_entry->>'identified')::boolean, true)),
      jsonb_build_object(
        'is_equipment', (v_entry->>'is_equipment')::boolean,
        'equip_slot', nullif(v_entry->>'equip_slot', ''),
        'durability', (v_entry->>'durability')::int,
        'affix_id', case when coalesce((v_entry->>'identified')::boolean, true) then v_clean_affix else null end,
        'identified', coalesce((v_entry->>'identified')::boolean, true),
        'random_stats', public.sanitize_equip_random_stats(v_entry->'random_stats', coalesce((v_entry->>'identified')::boolean, true))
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
                'affix_id', coalesce(mi.affix_id, nullif(mi.meta->>'affix_id', '')),
                'identified', coalesce(mi.identified, true),
                'random_stats', coalesce(mi.random_stats, '{}'::jsonb)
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
               'affix_id', coalesce(mi.affix_id, nullif(mi.meta->>'affix_id', '')),
               'identified', coalesce(mi.identified, true),
               'random_stats', coalesce(mi.random_stats, '{}'::jsonb)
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
        coalesce(mi.identified, true) as identified,
        coalesce(mi.random_stats, '{}'::jsonb) as random_stats,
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
          affix_id,
          identified,
          random_stats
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
          case when v_mi.identified then v_clean_affix else null end,
          v_mi.identified,
          public.sanitize_equip_random_stats(v_mi.random_stats, v_mi.identified)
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
       order by coalesce(ci.locked, false) asc, ci.bag_slot asc nulls last, ci.id asc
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
    if coalesce(v_ci.locked, false) = true then
      return jsonb_build_object('ok', false, 'code', 'ITEM_LOCKED', 'character_item_id', v_ci.id, 'item_id', v_ci.item_id, 'error', 'Locked items cannot be traded');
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
        'identified', coalesce(v_ci.identified, true),
        'random_stats', public.sanitize_equip_random_stats(v_ci.random_stats, coalesce(v_ci.identified, true)),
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
      identified,
      random_stats,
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
      case when coalesce((v_row_entry->>'identified')::boolean, true) then v_clean_affix else null end,
      coalesce((v_row_entry->>'identified')::boolean, true),
      public.sanitize_equip_random_stats(v_row_entry->'random_stats', coalesce((v_row_entry->>'identified')::boolean, true)),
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
               'affix_id', coalesce(ti.affix_id, ci.affix_id),
               'identified', coalesce(ci.identified, ti.identified, true),
               'random_stats', coalesce(ci.random_stats, ti.random_stats, '{}'::jsonb)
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
               'affix_id', coalesce(ti.affix_id, ci.affix_id),
               'identified', coalesce(ci.identified, ti.identified, true),
               'random_stats', coalesce(ci.random_stats, ti.random_stats, '{}'::jsonb)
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

create or replace function public.api_trade_confirm(
  p_session_token text,
  p_trade_id uuid,
  p_expected_version integer default null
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
  v_init_id uuid;
  v_part_id uuid;
  v_is_initiator boolean := false;
  v_new_init_conf boolean;
  v_new_part_conf boolean;
  v_init_char public.characters%rowtype;
  v_part_char public.characters%rowtype;
  v_locked_chars int := 0;
  v_ti record;
  v_src_ci public.character_items%rowtype;
  v_receiver_id uuid;
  v_is_equipment boolean;
  v_next_slot smallint;
  v_existing_stack_id bigint;
  v_new_init_cur bigint;
  v_new_part_cur bigint;
  v_transferred_items jsonb := '[]'::jsonb;
  v_now timestamptz := now();
begin
  if v_token = '' then
    return jsonb_build_object('ok', false, 'code', 'INVALID_SESSION', 'error', 'Invalid or expired session token');
  end if;

  if p_trade_id is null then
    return jsonb_build_object('ok', false, 'code', 'INVALID_TRADE', 'error', 'Trade id is required');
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

  if v_trade.status in ('completed', 'done') then
    return jsonb_build_object(
      'ok', true,
      'trade_id', p_trade_id,
      'status', 'completed',
      'settled', false,
      'already_completed', true,
      'offer_version', v_trade.offer_version
    );
  end if;

  if v_trade.status = 'cancelled' then
    return jsonb_build_object('ok', false, 'code', 'TRADE_CANCELLED', 'status', 'cancelled', 'error', 'Trade has been cancelled');
  end if;

  if v_trade.status <> 'active' then
    return jsonb_build_object('ok', false, 'code', 'TRADE_NOT_ACTIVE', 'status', v_trade.status, 'error', 'Trade is not active');
  end if;

  if p_expected_version is not null and p_expected_version <> v_trade.offer_version then
    return jsonb_build_object(
      'ok', false,
      'code', 'OFFER_VERSION_MISMATCH',
      'expected_version', p_expected_version,
      'current_version', v_trade.offer_version,
      'error', 'Trade offer changed since confirmation was requested'
    );
  end if;

  v_new_init_conf := case when v_is_initiator then true else coalesce(v_trade.initiator_confirmed, false) end;
  v_new_part_conf := case when not v_is_initiator then true else coalesce(v_trade.partner_confirmed, false) end;

  if not (v_new_init_conf and v_new_part_conf) then
    update public.trades
       set initiator_confirmed = v_new_init_conf,
           partner_confirmed = v_new_part_conf,
           a_locked = v_new_init_conf,
           b_locked = v_new_part_conf,
           updated_at = v_now
     where id = p_trade_id;

    return jsonb_build_object(
      'ok', true,
      'trade_id', p_trade_id,
      'status', 'waiting_partner',
      'settled', false,
      'initiator_confirmed', v_new_init_conf,
      'partner_confirmed', v_new_part_conf,
      'offer_version', v_trade.offer_version
    );
  end if;

  perform 1
    from public.characters c
   where c.id in (v_init_id, v_part_id)
     and c.deleted_at is null
   order by c.id asc
     for update;

  get diagnostics v_locked_chars = row_count;
  if v_locked_chars <> 2 then
    return jsonb_build_object('ok', false, 'code', 'PARTICIPANT_UNAVAILABLE', 'error', 'Participant unavailable at settlement');
  end if;

  select * into v_init_char from public.characters where id = v_init_id;
  select * into v_part_char from public.characters where id = v_part_id;

  perform 1
    from public.character_items ci
   where ci.character_id in (v_init_id, v_part_id)
   order by ci.id asc
     for update;

  if v_init_char.cur < v_trade.initiator_cur or v_part_char.cur < v_trade.partner_cur then
    update public.trades
       set initiator_confirmed = false,
           partner_confirmed = false,
           a_locked = false,
           b_locked = false,
           offer_version = offer_version + 1,
           updated_at = v_now
     where id = p_trade_id;

    return jsonb_build_object(
      'ok', false,
      'code', 'INSUFFICIENT_CURRENCY',
      'error', 'Participant lacks sufficient Cronia at settlement; confirmations reset'
    );
  end if;

  for v_ti in
    select
      ti.id,
      coalesce(ti.owner_character_id, ti.from_character_id) as owner_id,
      coalesce(ti.character_item_id, ti.item_row_id) as src_item_id,
      ti.item_id,
      coalesce(ti.enchant, ti.enhance, 0)::smallint as enchant_lv,
      ti.qty,
      ti.equip_slot
    from public.trade_items ti
    where ti.trade_id = p_trade_id
    order by ti.id asc
      for update
  loop
    select *
      into v_src_ci
      from public.character_items ci
     where ci.id = v_ti.src_item_id
       and ci.character_id = v_ti.owner_id;

    if not found
       or v_src_ci.equipped = true
       or coalesce(v_src_ci.bag_slot, 0) >= 100
       or v_src_ci.bound = true
       or v_src_ci.item_id <> v_ti.item_id
       or v_src_ci.enhance <> v_ti.enchant_lv
       or v_src_ci.qty < v_ti.qty then
      update public.trades
         set initiator_confirmed = false,
             partner_confirmed = false,
             a_locked = false,
             b_locked = false,
             offer_version = offer_version + 1,
             updated_at = v_now
       where id = p_trade_id;

      return jsonb_build_object(
        'ok', false,
        'code', case when found and v_src_ci.equipped then 'ITEM_EQUIPPED' else 'ITEM_STATE_CHANGED' end,
        'item_id', v_ti.item_id,
        'error', 'Offered item state changed before settlement; confirmations reset'
      );
    end if;
  end loop;

  begin
    v_new_init_cur := v_init_char.cur - v_trade.initiator_cur + v_trade.partner_cur;
    v_new_part_cur := v_part_char.cur - v_trade.partner_cur + v_trade.initiator_cur;

    update public.characters
       set cur = v_new_init_cur,
           updated_at = v_now
     where id = v_init_id;

    update public.characters
       set cur = v_new_part_cur,
           updated_at = v_now
     where id = v_part_id;

    for v_ti in
      select
        ti.id,
        coalesce(ti.owner_character_id, ti.from_character_id) as owner_id,
        coalesce(ti.character_item_id, ti.item_row_id) as src_item_id,
        ti.item_id,
        coalesce(ti.enchant, ti.enhance, 0)::smallint as enchant_lv,
        ti.qty,
        ti.equip_slot
      from public.trade_items ti
      where ti.trade_id = p_trade_id
      order by ti.id asc
    loop
      select *
        into v_src_ci
        from public.character_items ci
       where ci.id = v_ti.src_item_id
         and ci.character_id = v_ti.owner_id;

      v_receiver_id := case when v_ti.owner_id = v_init_id then v_part_id else v_init_id end;
      v_is_equipment := (
        v_src_ci.equip_slot is not null
        or v_src_ci.enhance > 0
        or coalesce(v_src_ci.bag_slot, 0) between 50 and 99
      );

      if v_is_equipment then
        select s::smallint
          into v_next_slot
          from generate_series(50, 99) as s
         where not exists (
                 select 1
                   from public.character_items rci
                  where rci.character_id = v_receiver_id
                    and rci.equipped = false
                    and rci.bag_slot = s::smallint
               )
         order by s asc
         limit 1;

        if v_next_slot is null then
          raise exception 'RECEIVER_BAG_FULL' using errcode = 'P0001';
        end if;

        if v_src_ci.qty = v_ti.qty then
          update public.character_items
             set character_id = v_receiver_id,
                 equipped = false,
                 bag_slot = v_next_slot
           where id = v_src_ci.id;
        else
          update public.character_items
             set qty = v_src_ci.qty - v_ti.qty
           where id = v_src_ci.id;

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
            random_stats
          )
          values (
            v_receiver_id,
            v_src_ci.item_id,
            v_src_ci.enhance,
            v_ti.qty,
            v_next_slot,
            v_src_ci.equip_slot,
            false,
            v_src_ci.durability,
            false,
            case when coalesce(v_src_ci.identified, true) then v_src_ci.affix_id else null end,
            coalesce(v_src_ci.identified, true),
            public.sanitize_equip_random_stats(v_src_ci.random_stats, coalesce(v_src_ci.identified, true))
          );
        end if;
      else
        if v_src_ci.qty = v_ti.qty then
          delete from public.character_items
           where id = v_src_ci.id;
        else
          update public.character_items
             set qty = v_src_ci.qty - v_ti.qty
           where id = v_src_ci.id;
        end if;

        select rci.id
          into v_existing_stack_id
          from public.character_items rci
         where rci.character_id = v_receiver_id
           and rci.equipped = false
           and rci.equip_slot is null
           and rci.enhance = 0
           and rci.bound = false
           and coalesce(rci.bag_slot, 0) between 0 and 49
           and rci.item_id = v_src_ci.item_id
         order by rci.bag_slot asc nulls last, rci.id asc
         limit 1;

        if v_existing_stack_id is not null then
          update public.character_items
             set qty = qty + v_ti.qty
           where id = v_existing_stack_id;
        else
          select s::smallint
            into v_next_slot
            from generate_series(0, 49) as s
           where not exists (
                   select 1
                     from public.character_items rci
                    where rci.character_id = v_receiver_id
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
            v_receiver_id,
            v_src_ci.item_id,
            0,
            v_ti.qty,
            v_next_slot,
            null,
            false,
            v_src_ci.durability,
            false,
            null
          );
        end if;
      end if;

      v_transferred_items := v_transferred_items || jsonb_build_array(
        jsonb_build_object(
          'from_character_id', v_ti.owner_id,
          'to_character_id', v_receiver_id,
          'item_id', v_ti.item_id,
          'enchant', v_ti.enchant_lv,
          'qty', v_ti.qty,
          'affix_id', v_src_ci.affix_id
        )
      );
    end loop;

    update public.trades
       set initiator_confirmed = true,
           partner_confirmed = true,
           a_locked = true,
           b_locked = true,
           status = 'completed',
           completed_at = v_now,
           closed_at = v_now,
           updated_at = v_now
     where id = p_trade_id;

    insert into public.audit_log (rpc_name, actor_character_id, payload, ok)
    values (
      'api_trade_confirm',
      v_caller_id,
      jsonb_build_object(
        'trade_id', p_trade_id,
        'initiator_character_id', v_init_id,
        'partner_character_id', v_part_id,
        'initiator_cur', v_trade.initiator_cur,
        'partner_cur', v_trade.partner_cur,
        'initiator_cur_before', v_init_char.cur,
        'initiator_cur_after', v_new_init_cur,
        'partner_cur_before', v_part_char.cur,
        'partner_cur_after', v_new_part_cur,
        'offer_version', v_trade.offer_version,
        'transferred_items', v_transferred_items
      ),
      true
    );
  exception
    when sqlstate 'P0001' then
      update public.trades
         set initiator_confirmed = false,
             partner_confirmed = false,
             a_locked = false,
             b_locked = false,
             updated_at = v_now
       where id = p_trade_id;

      return jsonb_build_object(
        'ok', false,
        'code', 'RECEIVER_BAG_FULL',
        'error', 'Receiver inventory does not have enough free slots'
      );
  end;

  return jsonb_build_object(
    'ok', true,
    'trade_id', p_trade_id,
    'status', 'completed',
    'settled', true,
    'offer_version', v_trade.offer_version,
    'initiator_cur_after', v_new_init_cur,
    'partner_cur_after', v_new_part_cur,
    'transferred_items', v_transferred_items,
    'server_time', v_now
  );
end;
$$;

create or replace function public.api_market_register(
  p_session_token text,
  p_item jsonb,
  p_ask_price bigint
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
  v_seller public.characters%rowtype;
  v_zone text;
  v_item_arg jsonb := coalesce(p_item, '{}'::jsonb);
  v_ask_price bigint := coalesce(p_ask_price, 0);
  v_req_row_id bigint := null;
  v_req_bag_slot smallint := null;
  v_req_item_id text := null;
  v_req_enhance integer := 0;
  v_req_affix text := null;
  v_req_qty integer := 1;
  v_raw_title text := '';
  v_clean_title text := '';
  v_active_cnt integer := 0;
  v_target public.character_items%rowtype;
  v_found_target boolean := false;
  v_is_equip boolean := false;
  v_alignment integer := 500;
  v_is_sanctuary_holder boolean := false;
  v_fee_bps integer := 500;
  v_fee_cur bigint := 0;
  v_net_proceeds bigint := 0;
  v_listing_id uuid;
  v_expires_at timestamptz;
  v_items jsonb := '[]'::jsonb;
  v_warehouse jsonb := '[]'::jsonb;
begin
  if v_token = '' then
    return jsonb_build_object('ok', false, 'code', 'INVALID_SESSION', 'error', '세션이 만료되었거나 유효하지 않습니다.');
  end if;

  if jsonb_typeof(v_item_arg) <> 'object' then
    return jsonb_build_object('ok', false, 'code', 'INVALID_ITEM', 'error', '위탁 등록할 아이템 정보가 유효하지 않습니다.');
  end if;

  if v_ask_price < 10 or v_ask_price > 500000000 then
    return jsonb_build_object(
      'ok', false,
      'code', 'INVALID_PRICE',
      'error', '희망 판매가는 10 ~ 500,000,000 뎅 사이여야 합니다.'
    );
  end if;

  v_req_item_id := nullif(lower(trim(coalesce(v_item_arg->>'item_id', ''))), '');
  if v_req_item_id is null or v_req_item_id !~ '^[a-z0-9_]{1,64}$' then
    return jsonb_build_object('ok', false, 'code', 'INVALID_ITEM', 'error', '유효하지 않은 아이템 식별자입니다.');
  end if;

  if v_req_item_id = 'bound_abyss_crystal' then
    return jsonb_build_object('ok', false, 'code', 'ITEM_BOUND', 'error', '귀속 아이템은 위탁 거래소에 등록할 수 없습니다.');
  end if;

  if v_item_arg ? 'qty' and jsonb_typeof(v_item_arg->'qty') in ('number', 'string') and (v_item_arg->>'qty') ~ '^[0-9]+$' then
    v_req_qty := (v_item_arg->>'qty')::integer;
  end if;
  if v_req_qty < 1 or v_req_qty > 9999 then
    return jsonb_build_object('ok', false, 'code', 'INVALID_QTY', 'error', '등록 수량은 1~9,999개 사이여야 합니다.');
  end if;

  if v_item_arg ? 'enhance' and jsonb_typeof(v_item_arg->'enhance') in ('number', 'string') and (v_item_arg->>'enhance') ~ '^[0-9]+$' then
    v_req_enhance := least(30, greatest(0, (v_item_arg->>'enhance')::integer));
  end if;

  v_req_affix := nullif(lower(trim(coalesce(v_item_arg->>'affix_id', ''))), '');
  if v_req_affix is not null and v_req_affix not in (
       'keen', 'fierce', 'sturdy', 'vital', 'arcane', 'vampiric', 'avarice', 'warding'
     ) then
    v_req_affix := null;
  end if;

  if v_item_arg ? 'character_item_id'
     and jsonb_typeof(v_item_arg->'character_item_id') in ('number', 'string')
     and (v_item_arg->>'character_item_id') ~ '^[0-9]+$' then
    v_req_row_id := (v_item_arg->>'character_item_id')::bigint;
  end if;

  if v_item_arg ? 'bag_slot'
     and jsonb_typeof(v_item_arg->'bag_slot') in ('number', 'string')
     and (v_item_arg->>'bag_slot') ~ '^[0-9]+$' then
    v_req_bag_slot := (v_item_arg->>'bag_slot')::smallint;
  end if;

  v_raw_title := regexp_replace(trim(coalesce(v_item_arg->>'item_name', '')), '[<>\[\]\r\n]+', '', 'g');
  v_clean_title := left(coalesce(nullif(v_raw_title, ''), v_req_item_id), 40);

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
    into v_seller
    from public.characters c
   where c.id = v_char_id
     and c.deleted_at is null
     for update;

  if not found then
    return jsonb_build_object('ok', false, 'code', 'INVALID_SESSION', 'error', '캐릭터 정보를 찾을 수 없습니다.');
  end if;

  v_zone := coalesce(nullif(btrim(v_seller.zone_id), ''), nullif(btrim(v_seller.last_map), ''), 'whisper_isle');
  if v_zone <> 'whisper_isle' and not public.is_safe_zone_id(v_zone) then
    return jsonb_build_object(
      'ok', false,
      'code', 'NOT_IN_SAFE_ZONE',
      'error', '위탁 물품 등록은 안전지대(속삭임 섬)에서만 가능합니다.'
    );
  end if;

  perform 1
    from public.character_items ci
   where ci.character_id = v_seller.id
   order by ci.id asc
     for update;

  select count(*)::int
    into v_active_cnt
    from public.trades t
   where t.a_character_id = v_seller.id
     and t.trade_kind = 'market'
     and t.status = 'listed';

  if v_active_cnt >= 8 then
    return jsonb_build_object(
      'ok', false,
      'code', 'MAX_LISTINGS_REACHED',
      'max_active_listings', 8,
      'error', '동시 위탁 등록 상한(8건)에 도달했습니다.'
    );
  end if;

  if v_req_row_id is not null then
    select *
      into v_target
      from public.character_items ci
     where ci.id = v_req_row_id
       and ci.character_id = v_seller.id
       and ci.item_id = v_req_item_id
     limit 1;
    v_found_target := found;
  end if;

  if not v_found_target and v_req_bag_slot is not null then
    select *
      into v_target
      from public.character_items ci
     where ci.character_id = v_seller.id
       and ci.equipped = false
       and ci.bag_slot = v_req_bag_slot
       and ci.item_id = v_req_item_id
     order by ci.id asc
     limit 1;
    v_found_target := found;
  end if;

  if not v_found_target then
    select *
      into v_target
      from public.character_items ci
     where ci.character_id = v_seller.id
       and ci.equipped = false
       and coalesce(ci.bag_slot, -1) < 100
       and ci.item_id = v_req_item_id
       and ci.enhance = v_req_enhance
       and ci.affix_id is not distinct from v_req_affix
       and coalesce(ci.locked, false) = false
       and ci.bound = false
     order by ci.bag_slot asc nulls last, ci.id asc
     limit 1;
    v_found_target := found;
  end if;

  if not v_found_target then
    return jsonb_build_object('ok', false, 'code', 'ITEM_NOT_FOUND', 'error', '가방에서 위탁 등록할 아이템을 찾을 수 없습니다.');
  end if;

  if v_target.equipped then
    return jsonb_build_object('ok', false, 'code', 'ITEM_EQUIPPED', 'error', '장착 중인 장비는 위탁 등록할 수 없습니다.');
  end if;

  if coalesce(v_target.bag_slot, -1) >= 100 then
    return jsonb_build_object('ok', false, 'code', 'ITEM_IN_WAREHOUSE', 'error', '개인 창고 아이템은 가방으로 꺼낸 뒤 등록하세요.');
  end if;

  if v_target.bound or v_target.item_id = 'bound_abyss_crystal' then
    return jsonb_build_object('ok', false, 'code', 'ITEM_BOUND', 'error', '귀속 아이템은 위탁 거래소에 등록할 수 없습니다.');
  end if;

  if coalesce(v_target.locked, false) then
    return jsonb_build_object('ok', false, 'code', 'ITEM_LOCKED', 'error', '잠금(🔒) 보호 중인 장비는 위탁 등록할 수 없습니다.');
  end if;

  v_is_equip := (
    v_target.equip_slot is not null
    or v_target.enhance > 0
    or v_target.affix_id is not null
    or coalesce(v_target.identified, true) = false
    or coalesce(v_target.random_stats, '{}'::jsonb) <> '{}'::jsonb
    or coalesce(v_target.bag_slot, -1) between 50 and 99
  );

  if v_is_equip and v_req_qty <> 1 then
    return jsonb_build_object('ok', false, 'code', 'INVALID_QTY', 'error', '장비 아이템은 1개 단위로만 위탁 등록할 수 있습니다.');
  end if;

  if v_target.qty < v_req_qty then
    return jsonb_build_object('ok', false, 'code', 'INSUFFICIENT_ITEM_QTY', 'error', '보유 수량이 부족합니다.');
  end if;

  select coalesce(a.alignment_score, a.value, 500)
    into v_alignment
    from public.alignments a
   where a.character_id = v_seller.id
   limit 1;
  v_alignment := coalesce(v_alignment, 500);

  select exists (
    select 1
      from public.guild_members gm
      join public.guilds g on g.id = gm.guild_id
     where gm.character_id = v_seller.id
       and gm.status = 'joined'
       and g.status = 'active'
       and g.sanctuary_holder_until is not null
       and g.sanctuary_holder_until > v_now
  ) into v_is_sanctuary_holder;

  if v_is_sanctuary_holder and v_alignment >= 300 then
    v_fee_bps := 300;
  else
    v_fee_bps := 500;
  end if;

  v_fee_cur := greatest(0, floor((v_ask_price::numeric * v_fee_bps::numeric) / 10000.0)::bigint);
  v_net_proceeds := greatest(0, v_ask_price - v_fee_cur);
  v_expires_at := v_now + interval '72 hours';

  if v_is_equip or v_target.qty = v_req_qty then
    delete from public.character_items
     where id = v_target.id;
  else
    update public.character_items
       set qty = qty - v_req_qty
     where id = v_target.id;
  end if;

  update public.characters
     set updated_at = v_now
   where id = v_seller.id;

  insert into public.trades (
    room_code,
    trade_kind,
    a_character_id,
    b_character_id,
    initiator_character_id,
    partner_character_id,
    status,
    ask_price,
    fee_cur,
    listing_title,
    expires_at,
    created_at,
    updated_at
  )
  values (
    v_seller.room_code,
    'market',
    v_seller.id,
    null,
    v_seller.id,
    null,
    'listed',
    v_ask_price,
    v_fee_cur,
    v_clean_title,
    v_expires_at,
    v_now,
    v_now
  )
  returning id into v_listing_id;

  insert into public.trade_items (
    trade_id,
    from_character_id,
    owner_character_id,
    item_row_id,
    character_item_id,
    item_id,
    qty,
    cur_amount,
    enhance,
    enchant,
    equip_slot,
    bag_slot,
    durability,
    bound,
    affix_id,
    identified,
    random_stats
  )
  values (
    v_listing_id,
    v_seller.id,
    v_seller.id,
    null,
    null,
    v_target.item_id,
    v_req_qty,
    0,
    v_target.enhance,
    v_target.enhance,
    case when v_is_equip then v_target.equip_slot else null end,
    null,
    v_target.durability,
    false,
    case when v_is_equip and coalesce(v_target.identified, true) then v_target.affix_id else null end,
    case when v_is_equip then coalesce(v_target.identified, true) else true end,
    case
      when v_is_equip then public.sanitize_equip_random_stats(v_target.random_stats, coalesce(v_target.identified, true))
      else '{}'::jsonb
    end
  );

  insert into public.audit_log (rpc_name, actor_character_id, payload, ok)
  values (
    'api_market_register',
    v_seller.id,
    jsonb_build_object(
      'listing_id', v_listing_id,
      'item_id', v_target.item_id,
      'qty', v_req_qty,
      'enhance', v_target.enhance,
      'affix_id', v_target.affix_id,
      'ask_price', v_ask_price,
      'fee_bps', v_fee_bps,
      'fee_cur', v_fee_cur,
      'net_proceeds', v_net_proceeds,
      'expires_at', v_expires_at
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
   where ci.character_id = v_seller.id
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
   where ci.character_id = v_seller.id
     and ci.equipped = false
     and coalesce(ci.bag_slot, -1) >= 100;

  return jsonb_build_object(
    'ok', true,
    'listing_id', v_listing_id,
    'item_id', v_target.item_id,
    'qty', v_req_qty,
    'enhance', v_target.enhance,
    'affix_id', v_target.affix_id,
    'ask_price', v_ask_price,
    'fee_bps', v_fee_bps,
    'fee_cur', v_fee_cur,
    'net_proceeds', v_net_proceeds,
    'expires_at', v_expires_at,
    'cur', v_seller.cur,
    'items', v_items,
    'warehouse', v_warehouse,
    'server_time', v_now
  );
end;
$$;

create or replace function public.api_market_list(
  p_session_token text,
  p_limit integer default 80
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
  v_lim integer := least(greatest(coalesce(p_limit, 80), 1), 120);
  v_caller record;
  v_alignment integer := 500;
  v_is_sanctuary_holder boolean := false;
  v_fee_bps integer := 500;
  v_my_active_count integer := 0;
  v_listings jsonb := '[]'::jsonb;
  v_my_listings jsonb := '[]'::jsonb;
begin
  if v_token = '' then
    return jsonb_build_object('ok', false, 'code', 'INVALID_SESSION', 'error', '세션이 만료되었거나 유효하지 않습니다.');
  end if;

  v_token_hash := encode(extensions.digest(convert_to(v_token, 'UTF8'), 'sha256'), 'hex');

  select c.id, c.room_code, c.name, c.class_id, c.level, c.cur, c.zone_id, c.last_map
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

  select coalesce(a.alignment_score, a.value, 500)
    into v_alignment
    from public.alignments a
   where a.character_id = v_caller.id
   limit 1;
  v_alignment := coalesce(v_alignment, 500);

  select exists (
    select 1
      from public.guild_members gm
      join public.guilds g on g.id = gm.guild_id
     where gm.character_id = v_caller.id
       and gm.status = 'joined'
       and g.status = 'active'
       and g.sanctuary_holder_until is not null
       and g.sanctuary_holder_until > v_now
  ) into v_is_sanctuary_holder;

  if v_is_sanctuary_holder and v_alignment >= 300 then
    v_fee_bps := 300;
  else
    v_fee_bps := 500;
  end if;

  select count(*)::int
    into v_my_active_count
    from public.trades t
   where t.a_character_id = v_caller.id
     and t.trade_kind = 'market'
     and t.status = 'listed';

  select coalesce(
           jsonb_agg(sub.row_json order by sub.row_created_at desc, sub.row_id desc),
           '[]'::jsonb
         )
    into v_listings
    from (
      select
        t.id as row_id,
        t.created_at as row_created_at,
        jsonb_build_object(
          'listing_id', t.id,
          'seller_character_id', t.a_character_id,
          'seller_name', coalesce(sc.name, '모험가'),
          'seller_class_id', coalesce(sc.class_id, 'knight'),
          'item_id', ti.item_id,
          'qty', ti.qty,
          'enhance', ti.enhance,
          'equip_slot', ti.equip_slot,
          'durability', ti.durability,
          'affix_id', ti.affix_id,
          'identified', coalesce(ti.identified, true),
          'random_stats', coalesce(ti.random_stats, '{}'::jsonb),
          'ask_price', t.ask_price,
          'fee_cur', t.fee_cur,
          'status', t.status,
          'created_at', t.created_at,
          'expires_at', t.expires_at
        ) as row_json
      from public.trades t
      join public.trade_items ti on ti.trade_id = t.id
      join public.characters sc on sc.id = t.a_character_id and sc.deleted_at is null
      where t.room_code = v_caller.room_code
        and t.trade_kind = 'market'
        and t.status = 'listed'
        and (t.expires_at is null or t.expires_at > v_now)
      order by t.created_at desc, t.id desc
      limit v_lim
    ) sub;

  select coalesce(
           jsonb_agg(
             sub.row_json
             order by
               case when sub.row_status = 'listed' then 0 else 1 end asc,
               sub.row_updated_at desc,
               sub.row_id desc
           ),
           '[]'::jsonb
         )
    into v_my_listings
    from (
      select
        t.id as row_id,
        t.status as row_status,
        coalesce(t.completed_at, t.closed_at, t.updated_at, t.created_at) as row_updated_at,
        jsonb_build_object(
          'listing_id', t.id,
          'seller_character_id', t.a_character_id,
          'seller_name', v_caller.name,
          'seller_class_id', v_caller.class_id,
          'buyer_character_id', t.buyer_character_id,
          'buyer_name', coalesce(bc.name, ''),
          'item_id', ti.item_id,
          'qty', ti.qty,
          'enhance', ti.enhance,
          'equip_slot', ti.equip_slot,
          'durability', ti.durability,
          'affix_id', ti.affix_id,
          'identified', coalesce(ti.identified, true),
          'random_stats', coalesce(ti.random_stats, '{}'::jsonb),
          'ask_price', t.ask_price,
          'fee_cur', t.fee_cur,
          'status', t.status,
          'created_at', t.created_at,
          'expires_at', t.expires_at,
          'completed_at', coalesce(t.completed_at, t.closed_at)
        ) as row_json
      from public.trades t
      join public.trade_items ti on ti.trade_id = t.id
      left join public.characters bc on bc.id = t.buyer_character_id
      where t.a_character_id = v_caller.id
        and t.trade_kind = 'market'
      order by
        case when t.status = 'listed' then 0 else 1 end asc,
        coalesce(t.completed_at, t.closed_at, t.updated_at, t.created_at) desc
      limit 24
    ) sub;

  return jsonb_build_object(
    'ok', true,
    'character_id', v_caller.id,
    'room_code', v_caller.room_code,
    'listings', v_listings,
    'my_listings', v_my_listings,
    'active_listing_count', v_my_active_count,
    'max_active_listings', 8,
    'fee_bps', v_fee_bps,
    'is_sanctuary_holder', v_is_sanctuary_holder,
    'alignment_score', v_alignment,
    'server_time', v_now
  );
end;
$$;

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
      identified,
      random_stats,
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
      case when coalesce(v_ti.identified, true) then v_clean_affix else null end,
      coalesce(v_ti.identified, true),
      public.sanitize_equip_random_stats(v_ti.random_stats, coalesce(v_ti.identified, true)),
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

create or replace function public.api_market_cancel(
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
  v_caller_id uuid;
  v_seller public.characters%rowtype;
  v_trade public.trades%rowtype;
  v_ti public.trade_items%rowtype;
  v_is_equip boolean := false;
  v_clean_affix text := null;
  v_total_rows integer := 0;
  v_existing_stack record;
  v_has_stack boolean := false;
  v_next_slot smallint := null;
  v_next_status text := 'cancelled';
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
    into v_caller_id
    from public.sessions s
   where s.token_hash = v_token_hash
     and s.expires_at > v_now
   limit 1;

  if v_caller_id is null then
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

  if v_trade.a_character_id <> v_caller_id then
    return jsonb_build_object('ok', false, 'code', 'NOT_LISTING_OWNER', 'error', '본인이 등록한 위탁 매물만 회수할 수 있습니다.');
  end if;

  if v_trade.status <> 'listed' then
    return jsonb_build_object('ok', false, 'code', 'LISTING_NOT_ACTIVE', 'error', '이미 판매되었거나 회수 완료된 매물입니다.');
  end if;

  select *
    into v_ti
    from public.trade_items ti
   where ti.trade_id = v_trade.id
   order by ti.id asc
   limit 1;

  if not found or v_ti.item_id is null then
    return jsonb_build_object('ok', false, 'code', 'LISTING_CORRUPTED', 'error', '회수할 물품 정보를 확인할 수 없습니다.');
  end if;

  select *
    into v_seller
    from public.characters c
   where c.id = v_caller_id
     and c.deleted_at is null
     for update;

  if not found then
    return jsonb_build_object('ok', false, 'code', 'INVALID_SESSION', 'error', '캐릭터 정보를 찾을 수 없습니다.');
  end if;

  perform 1
    from public.character_items ci
   where ci.character_id = v_seller.id
   order by ci.id asc
     for update;

  select count(*)::int
    into v_total_rows
    from public.character_items ci
   where ci.character_id = v_seller.id;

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
      return jsonb_build_object('ok', false, 'code', 'BAG_FULL', 'error', '보유 아이템 총량 상한(220칸)에 도달해 회수할 수 없습니다.');
    end if;

    select s::smallint
      into v_next_slot
      from generate_series(50, 99) as s
     where not exists (
             select 1
               from public.character_items sci
              where sci.character_id = v_seller.id
                and sci.equipped = false
                and sci.bag_slot = s::smallint
           )
     order by s asc
     limit 1;

    if v_next_slot is null then
      return jsonb_build_object('ok', false, 'code', 'BAG_FULL', 'error', '장비 가방(50칸)을 비운 뒤 회수해주세요.');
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
      v_seller.id,
      v_ti.item_id,
      v_ti.enhance,
      1,
      v_next_slot,
      v_ti.equip_slot,
      false,
      v_ti.durability,
      false,
      case when coalesce(v_ti.identified, true) then v_clean_affix else null end,
      coalesce(v_ti.identified, true),
      public.sanitize_equip_random_stats(v_ti.random_stats, coalesce(v_ti.identified, true)),
      false
    );
  else
    select sci.id, sci.qty
      into v_existing_stack
      from public.character_items sci
     where sci.character_id = v_seller.id
       and sci.equipped = false
       and sci.equip_slot is null
       and sci.enhance = 0
       and sci.bound = false
       and sci.affix_id is null
       and coalesce(sci.bag_slot, 0) between 0 and 49
       and sci.item_id = v_ti.item_id
     order by sci.bag_slot asc nulls last, sci.id asc
     limit 1;
    v_has_stack := found;

    if v_has_stack then
      if v_existing_stack.qty + v_ti.qty > 9999 then
        return jsonb_build_object('ok', false, 'code', 'STACK_CAP_EXCEEDED', 'error', '최대 중첩 수량(9,999개)을 초과해 회수할 수 없습니다.');
      end if;

      update public.character_items
         set qty = qty + v_ti.qty
       where id = v_existing_stack.id;
    else
      if v_total_rows >= 220 then
        return jsonb_build_object('ok', false, 'code', 'BAG_FULL', 'error', '보유 아이템 총량 상한(220칸)에 도달해 회수할 수 없습니다.');
      end if;

      select s::smallint
        into v_next_slot
        from generate_series(0, 49) as s
       where not exists (
               select 1
                 from public.character_items sci
                where sci.character_id = v_seller.id
                  and sci.equipped = false
                  and sci.bag_slot = s::smallint
             )
       order by s asc
       limit 1;

      if v_next_slot is null then
        return jsonb_build_object('ok', false, 'code', 'BAG_FULL', 'error', '소모품·재료 가방(50칸)을 비운 뒤 회수해주세요.');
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
        v_seller.id,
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

  if v_trade.expires_at is not null and v_trade.expires_at <= v_now then
    v_next_status := 'expired';
  else
    v_next_status := 'cancelled';
  end if;

  update public.trades
     set status = v_next_status,
         closed_at = v_now,
         updated_at = v_now
   where id = v_trade.id;

  update public.characters
     set updated_at = v_now
   where id = v_seller.id;

  insert into public.audit_log (rpc_name, actor_character_id, payload, ok)
  values (
    'api_market_cancel',
    v_seller.id,
    jsonb_build_object(
      'listing_id', v_trade.id,
      'final_status', v_next_status,
      'item_id', v_ti.item_id,
      'qty', v_ti.qty,
      'enhance', v_ti.enhance,
      'affix_id', v_clean_affix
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
   where ci.character_id = v_seller.id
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
   where ci.character_id = v_seller.id
     and ci.equipped = false
     and coalesce(ci.bag_slot, -1) >= 100;

  return jsonb_build_object(
    'ok', true,
    'listing_id', v_trade.id,
    'status', v_next_status,
    'item_id', v_ti.item_id,
    'qty', v_ti.qty,
    'enhance', v_ti.enhance,
    'equip_slot', v_ti.equip_slot,
    'affix_id', case when coalesce(v_ti.identified, true) then v_clean_affix else null end,
    'identified', coalesce(v_ti.identified, true),
    'random_stats', public.sanitize_equip_random_stats(v_ti.random_stats, coalesce(v_ti.identified, true)),
    'cur', v_seller.cur,
    'items', v_items,
    'warehouse', v_warehouse,
    'server_time', v_now
  );
end;
$$;

-- ----------------------------------------------------------------------------
-- 6) api_health: Phase C28 스키마 버전 및 미감정 영웅+ 장비 · 감정 주문서 상점 단독 판매 메타 노출 (100-arg 분할 준수)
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
    'schema_version', '20270101214000_phase_c28_unidentified_hero_gear_and_identify_rpc',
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
    'pin_change_enabled', true
  ) || jsonb_build_object(
    'proof_tower_enabled', true,
    'proof_tower_max_stage', 20,
    'max_save_items', 220,
    'map_count', 12,
    'equip_slot_count', 10,
    'equip_affixes_enabled', true,
    'equip_affix_count', 8,
    'unidentified_hero_gear_enabled', true,
    'identify_scroll_item_id', 'identify_scroll',
    'identify_scroll_shop_only', true,
    'identify_sub_stat_max_lines', 4,
    'identify_sub_stat_reroll_enabled', false,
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
-- 7) 실행 권한 명시적 회수·부여 및 PostgREST 스키마 캐시 리로드
-- ----------------------------------------------------------------------------
revoke all on function public.sanitize_equip_random_stats(jsonb, boolean) from public, anon, authenticated;
revoke all on function public.calc_character_combat_stats(uuid) from public, anon, authenticated;

revoke all on function public.api_identify_equip(text, jsonb) from public;
revoke all on function public.api_shop_buy(text, text, integer) from public;
revoke all on function public.api_get_character(text) from public;
revoke all on function public.api_save_progress(text, jsonb) from public;
revoke all on function public.api_craft_item(text, text, integer) from public;
revoke all on function public.api_learn_skill_tome(text, text) from public;
revoke all on function public.api_unlock_companion(text, text) from public;
revoke all on function public.api_proof_tower_complete(text, integer, integer) from public;
revoke all on function public.api_proof_tower_claim_weekly(text) from public;
revoke all on function public.api_reforge_equip_affix(text, jsonb) from public;
revoke all on function public.api_register_equip_collection(text, jsonb) from public;
revoke all on function public.api_guild_warehouse_deposit(text, bigint, jsonb) from public;
revoke all on function public.api_guild_warehouse_list(text, uuid) from public;
revoke all on function public.api_guild_warehouse_withdraw(text, bigint, jsonb) from public;
revoke all on function public.api_mail_send(text, uuid, text, text, text, bigint, jsonb) from public;
revoke all on function public.api_mail_list(text, text, integer) from public;
revoke all on function public.api_mail_read(text, uuid) from public;
revoke all on function public.api_mail_claim(text, uuid) from public;
revoke all on function public.api_trade_set_offer(text, uuid, bigint, jsonb) from public;
revoke all on function public.api_trade_get_state(text, uuid) from public;
revoke all on function public.api_trade_confirm(text, uuid, integer) from public;
revoke all on function public.api_market_register(text, jsonb, bigint) from public;
revoke all on function public.api_market_list(text, integer) from public;
revoke all on function public.api_market_buy(text, uuid) from public;
revoke all on function public.api_market_cancel(text, uuid) from public;
revoke all on function public.api_health() from public;

grant execute on function public.api_identify_equip(text, jsonb) to anon, authenticated;
grant execute on function public.api_shop_buy(text, text, integer) to anon, authenticated;
grant execute on function public.api_get_character(text) to anon, authenticated;
grant execute on function public.api_save_progress(text, jsonb) to anon, authenticated;
grant execute on function public.api_craft_item(text, text, integer) to anon, authenticated;
grant execute on function public.api_learn_skill_tome(text, text) to anon, authenticated;
grant execute on function public.api_unlock_companion(text, text) to anon, authenticated;
grant execute on function public.api_proof_tower_complete(text, integer, integer) to anon, authenticated;
grant execute on function public.api_proof_tower_claim_weekly(text) to anon, authenticated;
grant execute on function public.api_reforge_equip_affix(text, jsonb) to anon, authenticated;
grant execute on function public.api_register_equip_collection(text, jsonb) to anon, authenticated;
grant execute on function public.api_guild_warehouse_deposit(text, bigint, jsonb) to anon, authenticated;
grant execute on function public.api_guild_warehouse_list(text, uuid) to anon, authenticated;
grant execute on function public.api_guild_warehouse_withdraw(text, bigint, jsonb) to anon, authenticated;
grant execute on function public.api_mail_send(text, uuid, text, text, text, bigint, jsonb) to anon, authenticated;
grant execute on function public.api_mail_list(text, text, integer) to anon, authenticated;
grant execute on function public.api_mail_read(text, uuid) to anon, authenticated;
grant execute on function public.api_mail_claim(text, uuid) to anon, authenticated;
grant execute on function public.api_trade_set_offer(text, uuid, bigint, jsonb) to anon, authenticated;
grant execute on function public.api_trade_get_state(text, uuid) to anon, authenticated;
grant execute on function public.api_trade_confirm(text, uuid, integer) to anon, authenticated;
grant execute on function public.api_market_register(text, jsonb, bigint) to anon, authenticated;
grant execute on function public.api_market_list(text, integer) to anon, authenticated;
grant execute on function public.api_market_buy(text, uuid) to anon, authenticated;
grant execute on function public.api_market_cancel(text, uuid) to anon, authenticated;
grant execute on function public.api_health() to anon, authenticated;

notify pgrst, 'reload schema';
