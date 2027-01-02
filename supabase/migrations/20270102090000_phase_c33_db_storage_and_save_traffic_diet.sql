-- ============================================================================
-- Phase C33: 무료 플랜 DB 디스크(audit_log) 다이어트 & 자동저장 트래픽·페이로드 절감
-- - 20번째 신규 테이블 추가 금지 (활성 코어 테이블 18개 · 레거시 매핑 포함 물리 19개 상한 고정)
-- - 타 앱 보호 테이블 8종 절대 불가침
-- - api_save_progress: 정상 단순 자동저장의 audit_log 중복 적재 중단(위조 거부·레벨업·50만 뎅 이상 변동만 기록)
--   및 클라이언트 인벤토리 무변경 시 items 델타 생략 패치와 완벽 호환
-- - maint_purge_stale_game_data: 일상 로그 12시간 / 감사 로그 7일 보관으로 자동 순환 + 누적 단순 로그 멱등 정리
-- ============================================================================

-- ----------------------------------------------------------------------------
-- RPC: public.api_save_progress(text, jsonb)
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
              else 1
            end;
            if not v_is_gm and v_new_level < v_req_equip_lv then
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

  -- [Phase C33] 단순 반복 자동저장(뎅 소액 증감 · 물약 소모 · 버프 갱신)의 audit_log 폭증을 차단하고
  -- 위조 거부(rejected 발생), 레벨업, 대규모 재화 변동(50만 뎅 이상)만 감사 로그에 기록한다.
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
      'synced_at', v_now
    )
  );
end;
$$;

-- ----------------------------------------------------------------------------
-- RPC: public.maint_purge_stale_game_data (보관 주기 최적화: 일상 로그 12시간 · 일반 감사 로그 7일)
-- - characters / character_items 등 유저 성장·아이템 데이터는 절대 건드리지 않음
-- - 일반 사용자(anon/authenticated) 호출 차단 유지 (api_session_heartbeat 내부에서만 확률 실행)
-- ----------------------------------------------------------------------------
create or replace function public.maint_purge_stale_game_data(
  p_session_idle interval default interval '24 hours',
  p_verify_session_idle interval default interval '1 hour',
  p_routine_audit_keep interval default interval '12 hours',
  p_audit_keep interval default interval '7 days',
  p_batch integer default 1500
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_now timestamptz := now();
  v_batch int := least(greatest(coalesce(p_batch, 1500), 1), 5000);
  v_sessions int := 0;
  v_verify_sessions int := 0;
  v_routine_audit int := 0;
  v_old_audit int := 0;
begin
  if not pg_try_advisory_xact_lock(hashtextextended('valtra_maint_purge_stale_game_data', 0)) then
    return jsonb_build_object('ok', true, 'skipped', 'LOCKED');
  end if;

  with doomed as (
    select s.token_hash
      from public.sessions s
     where s.expires_at <= v_now
        or s.last_seen_at < (v_now - p_session_idle)
     order by s.last_seen_at asc
     limit v_batch
  )
  delete from public.sessions s
   using doomed d
   where s.token_hash = d.token_hash;
  get diagnostics v_sessions = row_count;

  with doomed as (
    select s.token_hash
      from public.sessions s
      join public.characters c on c.id = s.character_id
     where c.room_code like 'vfy\_%' escape '\'
       and s.last_seen_at < (v_now - p_verify_session_idle)
     limit v_batch
  )
  delete from public.sessions s
   using doomed d
   where s.token_hash = d.token_hash;
  get diagnostics v_verify_sessions = row_count;

  with doomed as (
    select a.id
      from public.audit_log a
     where a.ok
       and a.rpc_name in ('api_save_progress', 'api_party_distribute_exp')
       and a.created_at < (v_now - p_routine_audit_keep)
     limit v_batch
  )
  delete from public.audit_log a
   using doomed d
   where a.id = d.id;
  get diagnostics v_routine_audit = row_count;

  with doomed as (
    select a.id
      from public.audit_log a
     where a.created_at < (v_now - p_audit_keep)
     limit v_batch
  )
  delete from public.audit_log a
   using doomed d
   where a.id = d.id;
  get diagnostics v_old_audit = row_count;

  return jsonb_build_object(
    'ok', true,
    'purged_sessions', v_sessions,
    'purged_verify_sessions', v_verify_sessions,
    'purged_routine_audit', v_routine_audit,
    'purged_old_audit', v_old_audit
  );
end;
$$;

-- ----------------------------------------------------------------------------
-- 기존 누적된 단순 정상 자동저장·파티경험치 audit_log 및 7일 경과 로그 1회 멱등 정리
-- (유저 성장·아이템·거래·우편·결의단 데이터 및 이상 징후/위조 거부 감사 로그는 보존)
-- ----------------------------------------------------------------------------
delete from public.audit_log a
 where (
   (
     coalesce(a.ok, true) = true
     and a.rpc_name in ('api_save_progress', 'api_party_distribute_exp')
     and coalesce(
       case
         when jsonb_typeof(a.payload->'rejected') = 'array'
           then jsonb_array_length(a.payload->'rejected')
         else 0
       end,
       0
     ) = 0
   )
   or a.created_at < (now() - interval '7 days')
 );

analyze public.audit_log;


-- ----------------------------------------------------------------------------
-- RPC: public.api_health()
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
    'schema_version', '20270102090000_phase_c33_db_storage_and_save_traffic_diet',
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
    'max_save_items', 1150,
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
    'audit_keep_days', 7
  );
end;
$$;

-- ----------------------------------------------------------------------------
-- 실행 권한 명시적 회수·부여 및 PostgREST 스키마 캐시 리로드
-- ----------------------------------------------------------------------------
revoke all on function public.api_save_progress(text, jsonb) from public;
revoke all on function public.maint_purge_stale_game_data(interval, interval, interval, interval, integer) from public, anon, authenticated;
revoke all on function public.api_health() from public;

grant execute on function public.api_save_progress(text, jsonb) to anon, authenticated;
grant execute on function public.api_health() to anon, authenticated;

notify pgrst, 'reload schema';
