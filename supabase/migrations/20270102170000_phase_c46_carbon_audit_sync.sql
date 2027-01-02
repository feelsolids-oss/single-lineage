-- ============================================================================
-- 20270102170000_phase_c46_carbon_audit_sync.sql
-- 발트라 연대기 Phase C42~C46 카본 정밀 재감사 멱등 동기화:
--   1) api_abyss_rift_rankings: 심연의 균열 랭킹 최고 티어 필터 상한 4 -> 6티어 정합화
--   2) api_ranking_top: 결의단 랭킹 조회 시 만렙 초월 등급(★T1~★T40) 산출용 ancient_relic 포함
--   3) api_gm_action: 운영자 심연의 균열 해금/설정(unlock_abyss_rift / set_abyss_rift_tier) 상한 4 -> 6티어 확장
--   4) api_health: C42~C45 본문 100% 보존 + C46 카본 재감사 메타 플래그 갱신
-- - 재실행 가능한 100% 멱등(Idempotent) SQL (2회 연속 실행 시 오류 0건)
-- - 신규 테이블 추가 0건 (코어 16 / 물리 19 테이블 상한 고정)
-- - 모든 SECURITY DEFINER 함수는 SET search_path = public, extensions 고정
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1) RPC: public.api_abyss_rift_rankings(text, integer) — 1~6티어 확장
-- ----------------------------------------------------------------------------
create or replace function public.api_abyss_rift_rankings(
  p_session_token text,
  p_limit integer default 20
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
  v_limit int := least(20, greatest(1, coalesce(p_limit, 20)));
  v_caller record;
  v_week_idx bigint;
  v_epoch_id text;
  v_rem_sec int;
  v_rankings jsonb := '[]'::jsonb;
begin
  if v_token = '' then
    return jsonb_build_object('ok', false, 'code', 'INVALID_SESSION', 'error', '세션이 만료되었거나 유효하지 않습니다.');
  end if;

  v_token_hash := encode(extensions.digest(convert_to(v_token, 'UTF8'), 'sha256'), 'hex');

  select
    c.id,
    c.room_code,
    c.name,
    public.sanitize_abyss_rift_progress(c.abyss_rift) as abyss_rift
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

  v_week_idx := floor(extract(epoch from v_now) / 604800)::bigint;
  v_epoch_id := 'arr_' || v_week_idx::text;
  v_rem_sec := greatest(0, ceil(((v_week_idx + 1) * 604800) - extract(epoch from v_now))::int);

  select coalesce(
           jsonb_agg(
             jsonb_build_object(
               'character_id', r.id,
               'nickname', r.name,
               'class_id', r.class_id,
               'level', r.level,
               'power_score', r.power_score,
               'highest_tier', r.highest_tier,
               'best_clear_ms', r.best_highest_ms,
               'total_clears', r.total_clears
             )
           ),
           '[]'::jsonb
         )
    into v_rankings
    from (
      select
        b.id,
        b.name,
        b.class_id,
        b.level,
        b.power_score,
        coalesce((b.ar_clean->>'highest_tier')::int, 0) as highest_tier,
        case
          when jsonb_typeof(b.ar_clean->'best_highest_ms') = 'number'
            then (b.ar_clean->>'best_highest_ms')::int
          else null
        end as best_highest_ms,
        coalesce((b.ar_clean->>'total_clears')::int, 0) as total_clears,
        b.updated_at
      from (
        select
          c.id,
          c.name,
          c.class_id,
          c.level,
          c.power_score,
          c.updated_at,
          public.sanitize_abyss_rift_progress(c.abyss_rift) as ar_clean
        from public.characters c
        where c.room_code = v_caller.room_code
          and c.deleted_at is null
          and coalesce(c.is_gm, false) = false
          and greatest(0, least(6, coalesce((c.abyss_rift->>'highest_tier')::int, 0))) > 0
      ) b
      where coalesce((b.ar_clean->>'highest_tier')::int, 0) > 0
      order by
        coalesce((b.ar_clean->>'highest_tier')::int, 0) desc,
        case
          when jsonb_typeof(b.ar_clean->'best_highest_ms') = 'number'
            then (b.ar_clean->>'best_highest_ms')::int
          else null
        end asc nulls last,
        b.power_score desc,
        b.level desc,
        b.updated_at asc
      limit v_limit
    ) r;

  return jsonb_build_object(
    'ok', true,
    'room_code', v_caller.room_code,
    'weekly_epoch', v_epoch_id,
    'week_remaining_sec', v_rem_sec,
    'my_abyss_rift', v_caller.abyss_rift,
    'rankings', v_rankings,
    'server_time', v_now
  );
end;
$$;

-- ----------------------------------------------------------------------------
-- 2) RPC: public.api_ranking_top(text, text, int) — C30 본문 100% 보존 + ancient_relic 초월 등급 지원
-- ----------------------------------------------------------------------------
create or replace function public.api_ranking_top(
  p_room text,
  p_metric text default 'power_score',
  p_limit int default 20
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_room text := trim(coalesce(p_room, ''));
  v_metric text := coalesce(p_metric, 'power_score');
  v_limit int := least(greatest(coalesce(p_limit, 20), 1), 20);
  v_rows jsonb := '[]'::jsonb;
begin
  if char_length(v_room) < 2 or char_length(v_room) > 16 then
    return jsonb_build_object('ok', false, 'code', 'INVALID_ROOM');
  end if;

  if v_metric not in ('power_score', 'level', 'cur') then
    v_metric := 'power_score';
  end if;

  select coalesce(
           jsonb_agg(
             jsonb_build_object(
               'name', sub.name,
               'class_id', sub.class_id,
               'level', sub.level,
               'exp', sub.exp,
               'cur', sub.cur,
               'power_score', sub.power_score,
               'alignment', sub.alignment,
               'weapon_item_id', sub.weapon_item_id,
               'weapon_enhance', sub.weapon_enhance,
               'weapon_text', sub.weapon_text,
               'ancient_relic', public.sanitize_ancient_relic(sub.ancient_relic),
               'updated_at', sub.updated_at
             )
           ),
           '[]'::jsonb
         )
    into v_rows
    from (
      select
        c.name,
        c.class_id,
        c.level,
        c.exp,
        c.cur,
        c.power_score,
        coalesce(a.alignment_score, a.value, 500) as alignment,
        w.item_id as weapon_item_id,
        coalesce(w.enhance, 0) as weapon_enhance,
        case
          when w.item_id is null then '맨손'
          when w.enhance > 0 then '+' || w.enhance::text || ' ' || w.item_id
          else w.item_id
        end as weapon_text,
        c.ancient_relic,
        c.updated_at
      from public.characters c
      left join public.alignments a
        on a.character_id = c.id
      left join public.character_items w
        on w.character_id = c.id
       and w.equipped = true
       and w.equip_slot = 'weapon'
      where c.room_code = v_room
        and c.deleted_at is null
        and coalesce(c.is_gm, false) = false
      order by
        case when v_metric = 'level' then c.level::bigint
             when v_metric = 'cur' then c.cur
             else c.power_score::bigint
        end desc,
        c.level desc,
        c.power_score desc,
        c.exp desc
      limit v_limit
    ) sub;

  return jsonb_build_object(
    'ok', true,
    'room_code', v_room,
    'metric', v_metric,
    'limit', v_limit,
    'rankings', v_rows
  );
end;
$$;

-- ----------------------------------------------------------------------------
-- 3) RPC: public.api_gm_action(text, text, jsonb) — C36 본문 100% 보존 + 심연의 균열 6티어 해금 지원
-- ----------------------------------------------------------------------------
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
        if v_col_elem ~ '^[a-z0-9_]+:[a-z0-9_+]+$' and jsonb_array_length(v_col_arr) < 160 then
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

-- ----------------------------------------------------------------------------
-- 4) RPC: public.api_health() — C42~C45 본문 100% 보존 + C46 카본 재감사 메타 반영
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
    'schema_version', '20270102170000_phase_c46_carbon_audit_sync',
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
    'craft_recipe_count', 23,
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
  );
end;
$$;

-- ----------------------------------------------------------------------------
-- 5) 실행 권한 명시적 회수·부여 및 PostgREST 스키마 캐시 리로드
-- ----------------------------------------------------------------------------
revoke all on function public.api_abyss_rift_rankings(text, integer) from public;
grant execute on function public.api_abyss_rift_rankings(text, integer) to anon, authenticated;

revoke all on function public.api_ranking_top(text, text, int) from public;
grant execute on function public.api_ranking_top(text, text, int) to anon, authenticated;

revoke all on function public.api_gm_action(text, text, jsonb) from public;
grant execute on function public.api_gm_action(text, text, jsonb) to anon, authenticated;

revoke all on function public.api_health() from public;
grant execute on function public.api_health() to anon, authenticated;

notify pgrst, 'reload schema';
