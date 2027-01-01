-- ============================================================================
-- 20270101040000_phase_c19_equip_lock_and_affix_reforge.sql
-- Phase C19: 장비 잠금(🔒 locked) 보호 & 서버 권위 감정 재연마(🔮 api_reforge_equip_affix)
--   1) character_items.locked 컬럼 추가 (멱등 ADD COLUMN IF NOT EXISTS, 신규 테이블 0건)
--   2) api_get_character / api_save_progress / api_craft_item / api_learn_skill_tome /
--      api_unlock_companion: 장비 locked 상태 영속 저장 및 스냅샷 반환 100% 보존
--   3) api_guild_warehouse_deposit / api_mail_send / api_trade_set_offer:
--      잠금(locked = true) 장비의 소셜 외부 이전 시도 시 ITEM_LOCKED 로 서버 권위 차단
--   4) api_reforge_equip_affix(p_session_token, p_target):
--      등급별(일반/희귀/영웅/전설) 크로니아 + 사냥 재료 원자적 차감 후 부위 가중치 기반으로
--      기존 affix_id 와 절대 중복되지 않는 새 감정 접두(8종 중 1종) 100% 부여
--   5) api_health: Phase C19 스키마 버전 및 equip_lock_enabled / equip_affix_reforge_enabled 노출
--
-- [공유 Supabase 불가침 및 멱등성 선언]
-- - 타 앱 보호 테이블 8종은 조회·수정·삭제·권한 변경을 일절 수행하지 않는다.
-- - 신규 테이블 생성 0건, 모든 DDL/함수는 100% 멱등(ADD COLUMN IF NOT EXISTS / CREATE OR REPLACE).
-- - 모든 SECURITY DEFINER 함수는 SET search_path = public, extensions 를 명시한다.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 0) character_items 장비 잠금 보호 컬럼 추가 (멱등)
-- ----------------------------------------------------------------------------
alter table public.character_items
  add column if not exists locked boolean not null default false;

-- ----------------------------------------------------------------------------
-- 1) api_health: Phase C19 스키마 버전 및 잠금·감정 재연마 메타 노출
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
    'schema_version', '20270101040000_phase_c19_equip_lock_and_affix_reforge',
    'max_players', 20,
    'active_session_ttl_sec', 90,
    'heartbeat_interval_sec', 25,
    'social_snapshot_readonly', true,
    'single_active_session_enforced', true,
    'trade_stale_save_guard', true,
    'affix_social_transfer_preserved', true,
    'equip_lock_enabled', true,
    'equip_affix_reforge_enabled', true,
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
-- 2) api_get_character: items / warehouse JSONB 에 locked 상태 포함
-- ----------------------------------------------------------------------------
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

-- ----------------------------------------------------------------------------
-- 3) api_save_progress: 장비 locked 상태 영속 저장 (C1~C18 규칙 100% 보존)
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

  -- items 검증 및 원자적 교체 (최대 220건: 10장착 + 50소모품 + 50가방장비 + 100창고장비)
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
          v_item_id,
          v_item_enhance::smallint,
          v_item_qty,
          v_item_bag_slot::smallint,
          v_item_equip_slot,
          v_item_equipped,
          v_item_durability::smallint,
          v_item_bound,
          v_item_affix_id,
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
      'synced_at', v_now
    )
  );
end;
$$;

-- ----------------------------------------------------------------------------
-- 4) api_craft_item / api_learn_skill_tome / api_unlock_companion:
--    반환 items / warehouse 에 locked 상태 포함 (잠금 유실 방지)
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

-- ----------------------------------------------------------------------------
-- 5) 소셜 외부 이전 RPC 3종: 잠금(locked = true) 장비 ITEM_LOCKED 차단 가드 추가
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

-- ----------------------------------------------------------------------------
-- 6) api_reforge_equip_affix: 서버 권위 장비 감정 재연마(🔮 리롤) RPC (신규 51번째 RPC)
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

revoke all on function public.api_reforge_equip_affix(text, jsonb) from public;
grant execute on function public.api_reforge_equip_affix(text, jsonb) to anon, authenticated;

notify pgrst, 'reload schema';
