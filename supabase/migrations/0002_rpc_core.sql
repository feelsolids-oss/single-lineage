-- ============================================================================
-- 0002_rpc_core.sql
-- 코어 RPC 6종 (security definer, search_path = public, extensions)
-- ============================================================================

-- 1) api_health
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
    'schema_version', '0002_rpc_core'
  );
end;
$$;

-- 2) api_room_summary
create or replace function public.api_room_summary(
  p_room text,
  p_name text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_room text := trim(coalesce(p_room, ''));
  v_name text := nullif(trim(coalesce(p_name, '')), '');
  v_count int := 0;
  v_existing jsonb := null;
begin
  if char_length(v_room) < 2 or char_length(v_room) > 16 then
    return jsonb_build_object('ok', false, 'code', 'INVALID_ROOM');
  end if;

  select count(*)::int
    into v_count
    from public.characters c
   where c.room_code = v_room
     and c.deleted_at is null;

  if v_name is not null then
    select jsonb_build_object(
             'name', c.name,
             'level', c.level,
             'class_id', c.class_id
           )
      into v_existing
      from public.characters c
     where c.room_code = v_room
       and lower(c.name) = lower(v_name)
       and c.deleted_at is null
     limit 1;
  end if;

  return jsonb_build_object(
    'ok', true,
    'room_code', v_room,
    'registered_count', v_count,
    'max_players', 10,
    'existing', v_existing
  );
end;
$$;

-- 3) api_create_character
create or replace function public.api_create_character(
  p_room text,
  p_name text,
  p_class text,
  p_pin text
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_room text := trim(coalesce(p_room, ''));
  v_name text := trim(coalesce(p_name, ''));
  v_class text := trim(coalesce(p_class, ''));
  v_pin text := trim(coalesce(p_pin, ''));
  v_active_count int := 0;
  v_account_id uuid;
  v_char_id uuid;
  v_token text;
  v_token_hash text;
begin
  if char_length(v_room) < 2 or char_length(v_room) > 16 then
    return jsonb_build_object('ok', false, 'code', 'INVALID_ROOM');
  end if;

  if char_length(v_name) < 2 or char_length(v_name) > 10 then
    return jsonb_build_object('ok', false, 'code', 'INVALID_NAME');
  end if;

  if v_class not in ('knight', 'elf', 'wizard', 'dark') then
    return jsonb_build_object('ok', false, 'code', 'INVALID_CLASS');
  end if;

  if v_pin !~ '^\d{4}$' then
    return jsonb_build_object('ok', false, 'code', 'INVALID_PIN');
  end if;

  -- 동일 방 동시 생성 레이스 방지
  perform pg_advisory_xact_lock(hashtext('aden_room_' || v_room));

  select count(*)::int
    into v_active_count
    from public.characters c
   where c.room_code = v_room
     and c.deleted_at is null;

  if v_active_count >= 10 then
    return jsonb_build_object('ok', false, 'code', 'ROOM_FULL');
  end if;

  if exists (
    select 1
      from public.characters c
     where c.room_code = v_room
       and lower(c.name) = lower(v_name)
       and c.deleted_at is null
  ) then
    return jsonb_build_object('ok', false, 'code', 'NAME_TAKEN');
  end if;

  insert into public.accounts (anon_id)
  values ('anon_' || encode(gen_random_bytes(16), 'hex'))
  returning id into v_account_id;

  insert into public.characters (
    account_id,
    room_code,
    name,
    class_id,
    level,
    exp,
    cur,
    warehouse_cur,
    stat_points,
    last_map,
    last_x,
    last_y,
    power_score,
    pin_hash
  )
  values (
    v_account_id,
    v_room,
    v_name,
    v_class,
    1,
    0,
    5000,
    0,
    0,
    'village',
    13,
    15,
    120,
    crypt(v_pin, gen_salt('bf'))
  )
  returning id into v_char_id;

  insert into public.alignments (character_id, value)
  values (v_char_id, 500);

  -- 직업별 초기 장착 장비 4종 생성
  if v_class = 'knight' then
    insert into public.character_items (character_id, item_id, enhance, qty, equip_slot, equipped)
    values
      (v_char_id, 'wp_knight_1', 0, 1, 'weapon', true),
      (v_char_id, 'ar_helm_1',   0, 1, 'helm',   true),
      (v_char_id, 'ar_chain_1',  0, 1, 'armor',  true),
      (v_char_id, 'ar_shield_1', 0, 1, 'sub',    true);
  elsif v_class = 'elf' then
    insert into public.character_items (character_id, item_id, enhance, qty, equip_slot, equipped)
    values
      (v_char_id, 'wp_elf_1',    0, 1, 'weapon', true),
      (v_char_id, 'ar_elfcap_1', 0, 1, 'helm',   true),
      (v_char_id, 'ar_tunic_1',  0, 1, 'armor',  true),
      (v_char_id, 'ar_cloak_1',  0, 1, 'sub',    true);
  elsif v_class = 'wizard' then
    insert into public.character_items (character_id, item_id, enhance, qty, equip_slot, equipped)
    values
      (v_char_id, 'wp_wiz_1',    0, 1, 'weapon', true),
      (v_char_id, 'ar_hood_1',   0, 1, 'helm',   true),
      (v_char_id, 'ar_robe_1',   0, 1, 'armor',  true),
      (v_char_id, 'ar_mcloak_1', 0, 1, 'sub',    true);
  elsif v_class = 'dark' then
    insert into public.character_items (character_id, item_id, enhance, qty, equip_slot, equipped)
    values
      (v_char_id, 'wp_dark_1',    0, 1, 'weapon', true),
      (v_char_id, 'ar_mask_1',    0, 1, 'helm',   true),
      (v_char_id, 'ar_leather_1', 0, 1, 'armor',  true),
      (v_char_id, 'ar_boots_1',   0, 1, 'sub',    true);
  end if;

  -- 24바이트 hex 세션 토큰 발급 및 sha256 해시 저장 (만료 30일)
  v_token := encode(gen_random_bytes(24), 'hex');
  v_token_hash := encode(digest(convert_to(v_token, 'UTF8'), 'sha256'), 'hex');

  insert into public.sessions (token_hash, character_id, expires_at)
  values (v_token_hash, v_char_id, now() + interval '30 days');

  insert into public.audit_log (rpc_name, actor_character_id, payload, ok)
  values (
    'api_create_character',
    v_char_id,
    jsonb_build_object('room_code', v_room, 'name', v_name, 'class_id', v_class),
    true
  );

  return jsonb_build_object(
    'ok', true,
    'character_id', v_char_id,
    'session_token', v_token
  );
end;
$$;

-- 4) api_get_character
create or replace function public.api_get_character(p_token text)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_token text := trim(coalesce(p_token, ''));
  v_token_hash text;
  v_char record;
  v_alignment int := 500;
  v_items jsonb := '[]'::jsonb;
  v_warehouse jsonb := '[]'::jsonb;
  v_guild jsonb := null;
begin
  if v_token = '' then
    return jsonb_build_object('ok', false, 'code', 'INVALID_SESSION');
  end if;

  v_token_hash := encode(digest(convert_to(v_token, 'UTF8'), 'sha256'), 'hex');

  select
    c.id,
    c.room_code,
    c.name,
    c.class_id,
    c.level,
    c.exp,
    c.cur,
    c.warehouse_cur,
    c.stat_points,
    c.last_map,
    c.last_x,
    c.last_y,
    c.power_score,
    c.client_prefs,
    c.created_at,
    c.updated_at
  into v_char
  from public.sessions s
  join public.characters c on c.id = s.character_id
  where s.token_hash = v_token_hash
    and s.expires_at > now()
    and c.deleted_at is null
  limit 1;

  if not found then
    return jsonb_build_object('ok', false, 'code', 'INVALID_SESSION');
  end if;

  select coalesce(a.value, 500)
    into v_alignment
    from public.alignments a
   where a.character_id = v_char.id;
  v_alignment := coalesce(v_alignment, 500);

  -- 인벤토리 및 장착 장비 (equipped = false and bag_slot >= 100 제외)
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
               'bound', ci.bound
             )
             order by ci.equipped desc, ci.bag_slot asc nulls first, ci.id asc
           ),
           '[]'::jsonb
         )
    into v_items
    from public.character_items ci
   where ci.character_id = v_char.id
     and not (ci.equipped = false and coalesce(ci.bag_slot, -1) >= 100);

  -- 개인 창고 아이템 (equipped = false and bag_slot >= 100)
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
               'bound', ci.bound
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

  -- 소속 혈맹 요약
  select jsonb_build_object(
           'id', g.id,
           'name', g.name,
           'level', g.level,
           'rank', gm.rank
         )
    into v_guild
    from public.guild_members gm
    join public.guilds g on g.id = gm.guild_id
   where gm.character_id = v_char.id
   limit 1;

  return jsonb_build_object(
    'ok', true,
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
      'last_x', v_char.last_x,
      'last_y', v_char.last_y,
      'power_score', v_char.power_score,
      'client_prefs', v_char.client_prefs,
      'created_at', v_char.created_at,
      'updated_at', v_char.updated_at
    ),
    'alignment', v_alignment,
    'items', v_items,
    'warehouse', v_warehouse,
    'guild', v_guild
  );
end;
$$;

-- 5) api_save_progress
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
  v_char_id uuid;
  v_char public.characters%rowtype;
  v_cur_alignment int := 500;

  v_new_level smallint;
  v_new_exp bigint;
  v_new_cur bigint;
  v_new_warehouse_cur bigint;
  v_new_stat_points smallint;
  v_new_last_map text;
  v_new_last_x int;
  v_new_last_y int;
  v_new_client_prefs jsonb;
  v_new_alignment int;
  v_new_power_score int;
  v_enhance_sum int := 0;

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
  v_seen_equip_slots text[] := array[]::text[];
begin
  if v_token = '' then
    return jsonb_build_object('ok', false, 'code', 'INVALID_SESSION');
  end if;

  if p_patch is null or jsonb_typeof(p_patch) <> 'object' then
    return jsonb_build_object('ok', false, 'code', 'INVALID_PATCH');
  end if;

  v_token_hash := encode(digest(convert_to(v_token, 'UTF8'), 'sha256'), 'hex');

  select s.character_id
    into v_char_id
    from public.sessions s
   where s.token_hash = v_token_hash
     and s.expires_at > now()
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

  select coalesce(a.value, 500)
    into v_cur_alignment
    from public.alignments a
   where a.character_id = v_char.id;
  v_cur_alignment := coalesce(v_cur_alignment, 500);

  v_new_level := v_char.level;
  v_new_exp := v_char.exp;
  v_new_cur := v_char.cur;
  v_new_warehouse_cur := v_char.warehouse_cur;
  v_new_stat_points := v_char.stat_points;
  v_new_last_map := v_char.last_map;
  v_new_last_x := v_char.last_x;
  v_new_last_y := v_char.last_y;
  v_new_client_prefs := v_char.client_prefs;
  v_new_alignment := v_cur_alignment;

  -- 1) 화이트리스트 외 키는 전부 무시하고 rejected에 기록
  for v_key in select jsonb_object_keys(p_patch)
  loop
    if v_key not in (
      'level', 'exp', 'cur', 'warehouse_cur',
      'last_map', 'last_x', 'last_y', 'stat_points',
      'alignment', 'items', 'client_prefs'
    ) then
      v_rejected := array_append(v_rejected, v_key);
    end if;
  end loop;

  -- 2) level 검증: 1..40 및 현재 level <= 새 level <= 현재 level + 1
  if p_patch ? 'level' then
    begin
      if jsonb_typeof(p_patch->'level') = 'number' then
        v_tmp_int := (p_patch->>'level')::int;
        if v_tmp_int between 1 and 40 and v_tmp_int >= v_char.level and v_tmp_int <= (v_char.level + 1) then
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

  -- 3) exp 검증: 0 이상 및 (새 exp - 현재 exp) <= 14400
  if p_patch ? 'exp' then
    begin
      if jsonb_typeof(p_patch->'exp') = 'number' then
        v_tmp_bigint := round((p_patch->>'exp')::numeric)::bigint;
        if v_tmp_bigint >= 0 and (v_tmp_bigint - v_char.exp) <= 14400 then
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

  -- 4) cur / warehouse_cur 검증: 각각 0 이상 및 총화폐 증가분 <= 160000
  v_cand_cur := v_char.cur;
  v_cand_wh := v_char.warehouse_cur;

  if p_patch ? 'cur' then
    begin
      if jsonb_typeof(p_patch->'cur') = 'number' then
        v_tmp_bigint := round((p_patch->>'cur')::numeric)::bigint;
        if v_tmp_bigint >= 0 then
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
        if v_tmp_bigint >= 0 then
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
    if ((v_cand_cur + v_cand_wh) - (v_char.cur + v_char.warehouse_cur)) <= 160000 then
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

  -- 5) last_map 검증
  if p_patch ? 'last_map' then
    if jsonb_typeof(p_patch->'last_map') = 'string'
       and char_length(trim(p_patch->>'last_map')) between 1 and 32 then
      v_new_last_map := trim(p_patch->>'last_map');
      v_accepted := array_append(v_accepted, 'last_map');
    else
      v_rejected := array_append(v_rejected, 'last_map');
    end if;
  end if;

  -- 6) last_x / last_y 검증: 실수 입력도 round((값)::numeric)::int 변환, 0..200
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

  -- 7) stat_points 검증: 0..400
  if p_patch ? 'stat_points' then
    begin
      if jsonb_typeof(p_patch->'stat_points') = 'number' then
        v_tmp_int := (p_patch->>'stat_points')::int;
        if v_tmp_int between 0 and 400 then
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

  -- 8) alignment 검증: 0..1000
  if p_patch ? 'alignment' then
    begin
      if jsonb_typeof(p_patch->'alignment') = 'number' then
        v_tmp_int := round((p_patch->>'alignment')::numeric)::int;
        if v_tmp_int between 0 and 1000 then
          v_new_alignment := v_tmp_int;
          insert into public.alignments (character_id, value, updated_at)
          values (v_char.id, v_new_alignment, now())
          on conflict (character_id)
          do update set value = excluded.value, updated_at = now();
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

  -- 9) client_prefs 검증: jsonb object (4096바이트 이하)
  if p_patch ? 'client_prefs' then
    if jsonb_typeof(p_patch->'client_prefs') = 'object'
       and octet_length((p_patch->'client_prefs')::text) <= 4096 then
      v_new_client_prefs := p_patch->'client_prefs';
      v_accepted := array_append(v_accepted, 'client_prefs');
    else
      v_rejected := array_append(v_rejected, 'client_prefs');
    end if;
  end if;

  -- 10) items 검증 및 원자적 교체 (p_patch ? 'items'일 때만 실행)
  if p_patch ? 'items' then
    begin
      if jsonb_typeof(p_patch->'items') <> 'array'
         or jsonb_array_length(p_patch->'items') > 150 then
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
          v_item_bag_slot := case
            when v_elem ? 'bag_slot' and jsonb_typeof(v_elem->'bag_slot') <> 'null'
              then (v_elem->>'bag_slot')::int
            else null
          end;

          if v_item_id = '' or char_length(v_item_id) > 64 then
            v_items_valid := false;
            exit;
          end if;

          if v_item_enhance < 0 or v_item_enhance > 12 then
            v_items_valid := false;
            exit;
          end if;

          if v_item_qty < 1 or v_item_qty > 9999 then
            v_items_valid := false;
            exit;
          end if;

          if v_item_equip_slot is not null and v_item_equip_slot not in ('weapon', 'helm', 'armor', 'sub') then
            v_items_valid := false;
            exit;
          end if;

          if v_item_bag_slot is not null and (v_item_bag_slot < 0 or v_item_bag_slot > 199) then
            v_items_valid := false;
            exit;
          end if;

          if v_item_equipped then
            if v_item_equip_slot is null or v_item_equip_slot = any(v_seen_equip_slots) then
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
        v_item_bag_slot := case
          when v_elem ? 'bag_slot' and jsonb_typeof(v_elem->'bag_slot') <> 'null'
            then (v_elem->>'bag_slot')::int
          else null
        end;
        v_item_durability := least(greatest(coalesce((v_elem->>'durability')::int, 100), 0), 200);
        v_item_bound := coalesce((v_elem->>'bound')::boolean, false);

        insert into public.character_items (
          character_id,
          item_id,
          enhance,
          qty,
          bag_slot,
          equip_slot,
          equipped,
          durability,
          bound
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
          v_item_bound
        );
      end loop;

      v_accepted := array_append(v_accepted, 'items');
    else
      v_rejected := array_append(v_rejected, 'items');
    end if;
  end if;

  -- 11) 서버 권위 power_score 재계산: level * 120 + 장착 장비 enhance 합계 * 45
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
         last_x = v_new_last_x,
         last_y = v_new_last_y,
         client_prefs = v_new_client_prefs,
         power_score = v_new_power_score,
         updated_at = now()
   where id = v_char.id;

  -- 주요 수치 변동 또는 거부 키 발생 시 audit_log 기록
  if v_new_level <> v_char.level
     or v_new_cur <> v_char.cur
     or v_new_warehouse_cur <> v_char.warehouse_cur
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
          'power_score', v_char.power_score
        ),
        'after', jsonb_build_object(
          'level', v_new_level,
          'exp', v_new_exp,
          'cur', v_new_cur,
          'warehouse_cur', v_new_warehouse_cur,
          'power_score', v_new_power_score
        ),
        'accepted', to_jsonb(v_accepted),
        'rejected', to_jsonb(v_rejected)
      ),
      true
    );
  end if;

  return jsonb_build_object(
    'ok', true,
    'accepted', to_jsonb(v_accepted),
    'rejected', to_jsonb(v_rejected),
    'server_state', jsonb_build_object(
      'level', v_new_level,
      'exp', v_new_exp,
      'cur', v_new_cur,
      'warehouse_cur', v_new_warehouse_cur,
      'stat_points', v_new_stat_points,
      'alignment', v_new_alignment,
      'last_map', v_new_last_map,
      'last_x', v_new_last_x,
      'last_y', v_new_last_y,
      'power_score', v_new_power_score
    )
  );
end;
$$;

-- 6) api_ranking_top
create or replace function public.api_ranking_top(
  p_room text,
  p_metric text default 'power_score',
  p_limit int default 10
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_room text := trim(coalesce(p_room, ''));
  v_metric text := coalesce(p_metric, 'power_score');
  v_limit int := least(greatest(coalesce(p_limit, 10), 1), 10);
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
        coalesce(a.value, 500) as alignment,
        w.item_id as weapon_item_id,
        coalesce(w.enhance, 0) as weapon_enhance,
        case
          when w.item_id is null then '맨손'
          when w.enhance > 0 then '+' || w.enhance::text || ' ' || w.item_id
          else w.item_id
        end as weapon_text,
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
    'rankings', v_rows
  );
end;
$$;

-- ============================================================================
-- 함수 실행 권한 정리: PUBLIC 회수 후 anon, authenticated 에만 GRANT EXECUTE
-- ============================================================================
revoke all on function public.api_health() from public;
revoke all on function public.api_room_summary(text, text) from public;
revoke all on function public.api_create_character(text, text, text, text) from public;
revoke all on function public.api_get_character(text) from public;
revoke all on function public.api_save_progress(text, jsonb) from public;
revoke all on function public.api_ranking_top(text, text, int) from public;

grant execute on function public.api_health() to anon, authenticated;
grant execute on function public.api_room_summary(text, text) to anon, authenticated;
grant execute on function public.api_create_character(text, text, text, text) to anon, authenticated;
grant execute on function public.api_get_character(text) to anon, authenticated;
grant execute on function public.api_save_progress(text, jsonb) to anon, authenticated;
grant execute on function public.api_ranking_top(text, text, int) to anon, authenticated;
