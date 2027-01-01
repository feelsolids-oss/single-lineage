-- ============================================================================
-- 20270101080000_phase_c23_proof_tower.sql
-- Phase C23: 증명의 탑 (1~20단계 단계별 도전 던전 · 최초 격파 보상 · 주간 도달 정산 · 랭킹)
--   1) 신규 테이블 생성 0건 (코어 16 / 물리 19 테이블 상한 엄수):
--      기존 public.characters 에 proof_tower jsonb 컬럼을 멱등 확장(ADD COLUMN IF NOT EXISTS).
--   2) api_get_character / api_save_progress:
--      Phase C20 최신 본문을 100% 보존하면서 proof_tower 조회 및 클라이언트 임의 덮어쓰기 차단.
--   3) api_proof_tower_complete(p_session_token, p_stage, p_elapsed_ms):
--      순차 단계 해금(1~20단계), 레벨(Lv.20+), 제한시간 검증 후 최초 클리어 확정 보상(크로니아·
--      결속의 심연 결정[귀속]·별철·영혼 결속석·축복의 강화 서·비전 도약 강화 서·고룡 재료) 및
--      반복 격파 크로니아, 단계별 최단 기록을 원자 지급·갱신한다.
--   4) api_proof_tower_claim_weekly(p_session_token):
--      결정론적 7일 에포크 회차(ptw_<idx>) 기준 최고 도달 단계에 따른 주간 정산 보상을 회차당 1회 지급.
--   5) api_proof_tower_rankings(p_session_token, p_limit):
--      무잠금(Read-Only) 조회로 월드 내 최고 도달 단계 및 최단 클리어 타임 순위(최대 20위)를 반환.
--   6) api_health: Phase C23 스키마 버전 및 proof_tower_enabled / proof_tower_max_stage 메타 노출.
--
-- [공유 Supabase 불가침 및 멱등성 선언]
-- - 타 앱 보호 테이블 8종은 조회·수정·삭제·권한 변경을 일절 수행하지 않는다.
-- - 신규 테이블 생성 0건, 모든 DDL/함수는 100% 멱등(ADD COLUMN IF NOT EXISTS / CREATE OR REPLACE).
-- - 모든 SECURITY DEFINER 함수는 SET search_path = public, extensions 를 명시한다.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 0) public.characters 증명의 탑 진행도(proof_tower) JSONB 컬럼 멱등 추가
-- ----------------------------------------------------------------------------
alter table public.characters
  add column if not exists proof_tower jsonb not null default '{}'::jsonb;

-- ----------------------------------------------------------------------------
-- 1) api_health: Phase C23 스키마 버전 및 증명의 탑 메타 노출 (C1~C22 보존)
-- ----------------------------------------------------------------------------
create or replace function public.api_health()
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
begin
  -- PostgreSQL FUNC_MAX_ARGS(100개 = 50 key-value 쌍) 상한을 초과하지 않도록 jsonb || 병합으로 반환
  return jsonb_build_object(
    'ok', true,
    'db_time', now(),
    'schema_version', '20270101080000_phase_c23_proof_tower',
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
-- 2) api_get_character: character 객체에 proof_tower 포함 (C1~C22 보존)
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

-- ----------------------------------------------------------------------------
-- 3) api_save_progress: 서버 전용 권위 proof_tower 보존 및 server_state 반환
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
      'equip_collection', coalesce(v_char.equip_collection, '[]'::jsonb),
      'proof_tower', coalesce(v_char.proof_tower, '{}'::jsonb),
      'synced_at', v_now
    )
  );
end;
$$;

-- ----------------------------------------------------------------------------
-- 4) api_proof_tower_complete: 증명의 탑 단계 클리어 서버 권위 보상·기록 확정 RPC
-- ----------------------------------------------------------------------------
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

-- ----------------------------------------------------------------------------
-- 5) api_proof_tower_claim_weekly: 증명의 탑 주간 도달 단계 정산 보상 RPC
-- ----------------------------------------------------------------------------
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

-- ----------------------------------------------------------------------------
-- 6) api_proof_tower_rankings: 무잠금(Read-Only) 증명의 탑 단계·최단시간 랭킹 조회 RPC
-- ----------------------------------------------------------------------------
create or replace function public.api_proof_tower_rankings(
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
  v_cycle_id text;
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
    coalesce(c.proof_tower, '{}'::jsonb) as proof_tower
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
  v_cycle_id := 'ptw_' || v_week_idx::text;
  v_rem_sec := greatest(0, ceil(((v_week_idx + 1) * 604800) - extract(epoch from v_now))::int);

  select coalesce(
           jsonb_agg(
             jsonb_build_object(
               'character_id', r.id,
               'nickname', r.name,
               'class_id', r.class_id,
               'level', r.level,
               'power_score', r.power_score,
               'highest_stage', r.highest_stage,
               'best_highest_ms', r.best_highest_ms,
               'total_clears', r.total_clears
             )
           ),
           '[]'::jsonb
         )
    into v_rankings
    from (
      select
        c.id,
        c.name,
        c.class_id,
        c.level,
        c.power_score,
        greatest(0, least(20, coalesce((c.proof_tower->>'highest_stage')::int, 0))) as highest_stage,
        case
          when c.proof_tower ? 'best_highest_ms' and jsonb_typeof(c.proof_tower->'best_highest_ms') = 'number'
            then (c.proof_tower->>'best_highest_ms')::int
          else null
        end as best_highest_ms,
        greatest(0, coalesce((c.proof_tower->>'total_clears')::int, 0)) as total_clears,
        c.updated_at
      from public.characters c
      where c.room_code = v_caller.room_code
        and c.deleted_at is null
        and greatest(0, least(20, coalesce((c.proof_tower->>'highest_stage')::int, 0))) > 0
      order by
        greatest(0, least(20, coalesce((c.proof_tower->>'highest_stage')::int, 0))) desc,
        case
          when c.proof_tower ? 'best_highest_ms' and jsonb_typeof(c.proof_tower->'best_highest_ms') = 'number'
            then (c.proof_tower->>'best_highest_ms')::int
          else null
        end asc nulls last,
        c.power_score desc,
        c.level desc,
        c.updated_at asc
      limit v_limit
    ) r;

  return jsonb_build_object(
    'ok', true,
    'room_code', v_caller.room_code,
    'week_cycle_id', v_cycle_id,
    'week_remaining_sec', v_rem_sec,
    'my_proof_tower', v_caller.proof_tower,
    'rankings', v_rankings,
    'server_time', v_now
  );
end;
$$;

-- ----------------------------------------------------------------------------
-- 7) 실행 권한 명시적 회수·부여 및 PostgREST 스키마 캐시 리로드
-- ----------------------------------------------------------------------------
revoke all on function public.api_health() from public;
revoke all on function public.api_get_character(text) from public;
revoke all on function public.api_save_progress(text, jsonb) from public;
revoke all on function public.api_proof_tower_complete(text, integer, integer) from public;
revoke all on function public.api_proof_tower_claim_weekly(text) from public;
revoke all on function public.api_proof_tower_rankings(text, integer) from public;

grant execute on function public.api_health() to anon, authenticated;
grant execute on function public.api_get_character(text) to anon, authenticated;
grant execute on function public.api_save_progress(text, jsonb) to anon, authenticated;
grant execute on function public.api_proof_tower_complete(text, integer, integer) to anon, authenticated;
grant execute on function public.api_proof_tower_claim_weekly(text) to anon, authenticated;
grant execute on function public.api_proof_tower_rankings(text, integer) to anon, authenticated;

notify pgrst, 'reload schema';
