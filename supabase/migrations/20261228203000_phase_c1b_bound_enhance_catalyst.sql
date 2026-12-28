-- ============================================================================
-- 20261228203000_phase_c1b_bound_enhance_catalyst.sql
-- 발트라 연대기 Phase C1-B: 지하 미궁(Lv.37~60) 드롭 연동 '+7 이상 귀속 강화 촉매'
-- (결속의 심연 결정, bound_abyss_crystal) 귀속 무결성 강제 및 거래·우편·결의단 창고 이전 차단
-- - 재실행 가능한 100% 멱등(Idempotent) SQL (2회 연속 실행 시 오류 0건)
-- - 발트라 전용 19개 테이블 고정(신규 테이블 생성 0건, 공개 RPC 46종 고정)
-- - 모든 SECURITY DEFINER 함수는 SET search_path = public, extensions 고정
-- - GOWON 공유 프로젝트 내 타 앱 보호 테이블(8종)은 절대 건드리지 않음:
--   gowon_accounts, gowon_rankings, gowon_lounge_chats, gowon_monthly_entries,
--   gowon_monthly_claims, gowon_attendance_claims, user_coupons, eosa_players
-- - 사전 백업 파일: valtra_full_20261228_202500.sql / valtra_data_only_20261228_202500.sql
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1) 귀속 촉매(bound_abyss_crystal) 기존 행 정합성 보정 및 4대 아이템 테이블 CHECK 제약조건 멱등 추가
-- ----------------------------------------------------------------------------
update public.character_items
   set bound = true,
       equipped = false,
       equip_slot = null,
       enhance = 0
 where item_id = 'bound_abyss_crystal'
   and (
     bound is distinct from true
     or equipped is distinct from false
     or equip_slot is not null
     or enhance <> 0
   );

delete from public.trade_items
 where item_id = 'bound_abyss_crystal'
    or bound = true;

delete from public.mail_items
 where item_id = 'bound_abyss_crystal'
    or bound = true;

delete from public.guild_warehouse_items
 where item_id = 'bound_abyss_crystal'
    or bound = true;

alter table public.character_items
  drop constraint if exists character_items_bound_catalyst_check;

alter table public.character_items
  add constraint character_items_bound_catalyst_check
  check (
    item_id <> 'bound_abyss_crystal'
    or (bound = true and equipped = false and equip_slot is null and enhance = 0)
  );

alter table public.trade_items
  drop constraint if exists trade_items_no_bound_catalyst_check;

alter table public.trade_items
  add constraint trade_items_no_bound_catalyst_check
  check (bound = false and item_id <> 'bound_abyss_crystal');

alter table public.mail_items
  drop constraint if exists mail_items_no_bound_catalyst_check;

alter table public.mail_items
  add constraint mail_items_no_bound_catalyst_check
  check (bound = false and item_id <> 'bound_abyss_crystal');

alter table public.guild_warehouse_items
  drop constraint if exists guild_warehouse_items_no_bound_catalyst_check;

alter table public.guild_warehouse_items
  add constraint guild_warehouse_items_no_bound_catalyst_check
  check (bound = false and item_id <> 'bound_abyss_crystal');

-- ----------------------------------------------------------------------------
-- 2) api_health: 스키마 버전 및 +7 귀속 강화 촉매 활성화 메타 노출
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
    'schema_version', '20261228203000_phase_c1b_bound_enhance_catalyst',
    'max_players', 20,
    'active_session_ttl_sec', 90,
    'heartbeat_interval_sec', 25,
    'shop_max_bulk_qty', 999,
    'craft_max_qty', 99,
    'max_enhance', 30,
    'max_level', 60,
    'enhance_catalyst_enabled', true,
    'enhance_catalyst_from', 7,
    'enhance_catalyst_item_id', 'bound_abyss_crystal',
    'party_exp_bonus_pct', jsonb_build_object('1', 100, '2', 130, '3', 155, '4', 180)
  );
end;
$$;

revoke all on function public.api_health() from public;
grant execute on function public.api_health() to anon, authenticated;

-- ----------------------------------------------------------------------------
-- 3) api_save_progress: bound_abyss_crystal 아이템 화이트리스트 허용 및 서버 권위 bound = true 강제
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
  v_char_id uuid;
  v_char public.characters%rowtype;
  v_cur_alignment int := 500;

  v_new_level smallint;
  v_new_exp bigint;
  v_new_cur bigint;
  v_new_warehouse_cur bigint;
  v_new_stat_points smallint;
  v_new_last_map text;
  v_new_zone_id text;
  v_new_last_x int;
  v_new_last_y int;
  v_new_hp int;
  v_new_max_hp int;
  v_new_client_prefs jsonb;
  v_new_alignment int;
  v_new_power_score int;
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

  select coalesce(a.alignment_score, a.value, 500)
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
  v_new_zone_id := coalesce(nullif(btrim(v_char.zone_id), ''), v_char.last_map, 'whisper_isle');
  v_new_last_x := v_char.last_x;
  v_new_last_y := v_char.last_y;
  v_new_hp := v_char.hp;
  v_new_max_hp := v_char.max_hp;
  v_new_client_prefs := v_char.client_prefs;
  v_new_alignment := v_cur_alignment;

  -- 화이트리스트 외 키(unlocked_skills, power_score 등)는 전부 무시하고 rejected에 기록
  for v_key in select jsonb_object_keys(p_patch)
  loop
    if v_key not in (
      'level', 'exp', 'cur', 'warehouse_cur',
      'last_map', 'zone_id', 'last_x', 'last_y', 'stat_points',
      'hp', 'max_hp', 'alignment', 'items', 'client_prefs'
    ) then
      v_rejected := array_append(v_rejected, v_key);
    end if;
  end loop;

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
    if jsonb_typeof(p_patch->'last_map') = 'string'
       and char_length(trim(p_patch->>'last_map')) between 1 and 32 then
      v_new_last_map := trim(p_patch->>'last_map');
      v_new_zone_id := v_new_last_map;
      v_accepted := array_append(v_accepted, 'last_map');
    else
      v_rejected := array_append(v_rejected, 'last_map');
    end if;
  end if;

  if p_patch ? 'zone_id' then
    if jsonb_typeof(p_patch->'zone_id') = 'string'
       and char_length(trim(p_patch->>'zone_id')) between 1 and 32 then
      v_new_zone_id := trim(p_patch->>'zone_id');
      if not (p_patch ? 'last_map') then
        v_new_last_map := v_new_zone_id;
      end if;
      v_accepted := array_append(v_accepted, 'zone_id');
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
          values (v_char.id, v_new_alignment, v_new_alignment, now())
          on conflict (character_id)
          do update set
            value = excluded.value,
            alignment_score = excluded.alignment_score,
            updated_at = now();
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

  -- items 검증 및 원자적 교체 (bound_abyss_crystal 귀속 촉매 포함 및 bound=true 서버 권위 강제)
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

          if v_item_id = 'bound_abyss_crystal'
             and (v_item_equipped or v_item_equip_slot is not null or v_item_enhance <> 0) then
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
        v_item_bound := coalesce((v_elem->>'bound')::boolean, false) or (v_item_id = 'bound_abyss_crystal');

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

  update public.characters
     set level = v_new_level
   where id = v_char.id;

  select * into v_st from public.calc_character_combat_stats(v_char.id);
  v_new_max_hp := greatest(1, coalesce(v_st.max_hp, 240));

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

  -- unlocked_skills 컬럼은 절대 덮어쓰지 않고 서버 권위를 그대로 보존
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
         updated_at = now()
   where id = v_char.id;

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
      'zone_id', v_new_zone_id,
      'last_x', v_new_last_x,
      'last_y', v_new_last_y,
      'hp', v_new_hp,
      'max_hp', v_new_max_hp,
      'power_score', v_new_power_score,
      'unlocked_skills', coalesce(v_char.unlocked_skills, '[]'::jsonb)
    )
  );
end;
$$;

revoke all on function public.api_save_progress(text, jsonb) from public;
grant execute on function public.api_save_progress(text, jsonb) to anon, authenticated;

-- ----------------------------------------------------------------------------
-- 4) api_trade_set_offer: 귀속 촉매(bound_abyss_crystal) 및 bound=true 아이템 1:1 거래 등록 차단
-- ----------------------------------------------------------------------------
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
  v_req_qty int;
  v_ci public.character_items%rowtype;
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

  -- 락 계층: trades -> characters -> character_items(id ASC)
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
    if v_elem ? 'character_item_id' and jsonb_typeof(v_elem->'character_item_id') in ('number', 'string') then
      v_req_row_id := (v_elem->>'character_item_id')::bigint;
    elsif v_elem ? 'item_row_id' and jsonb_typeof(v_elem->'item_row_id') in ('number', 'string') then
      v_req_row_id := (v_elem->>'item_row_id')::bigint;
    elsif v_elem ? 'id' and jsonb_typeof(v_elem->'id') in ('number', 'string') then
      v_req_row_id := (v_elem->>'id')::bigint;
    end if;

    v_req_bag_slot := null;
    if v_elem ? 'bag_slot' and jsonb_typeof(v_elem->'bag_slot') in ('number', 'string') then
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
         and not (ci.id = any(v_used_row_ids))
       order by ci.bag_slot asc nulls last, ci.id asc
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
        'bound', false
      )
    );
  end loop;

  delete from public.trade_items
   where trade_id = p_trade_id
     and coalesce(owner_character_id, from_character_id) = v_caller_id;

  for v_row_entry in select jsonb_array_elements(v_validated_rows)
  loop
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

revoke all on function public.api_trade_set_offer(text, uuid, bigint, jsonb) from public;
grant execute on function public.api_trade_set_offer(text, uuid, bigint, jsonb) to anon, authenticated;

-- ----------------------------------------------------------------------------
-- 5) api_mail_send: 귀속 촉매(bound_abyss_crystal) 및 bound=true 아이템 에스크로 우편 첨부 차단
-- ----------------------------------------------------------------------------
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
  v_req_qty int;
  v_ci public.character_items%rowtype;
  v_is_equip boolean;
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
    if v_elem ? 'character_item_id' and jsonb_typeof(v_elem->'character_item_id') in ('number', 'string') then
      v_req_row_id := (v_elem->>'character_item_id')::bigint;
    elsif v_elem ? 'item_row_id' and jsonb_typeof(v_elem->'item_row_id') in ('number', 'string') then
      v_req_row_id := (v_elem->>'item_row_id')::bigint;
    elsif v_elem ? 'id' and jsonb_typeof(v_elem->'id') in ('number', 'string') then
      v_req_row_id := (v_elem->>'id')::bigint;
    end if;

    v_req_bag_slot := null;
    if v_elem ? 'bag_slot' and jsonb_typeof(v_elem->'bag_slot') in ('number', 'string') then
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
         and not (ci.id = any(v_used_row_ids))
       order by ci.bag_slot asc nulls last, ci.id asc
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
    insert into public.mail_items (
      mail_id,
      item_row_id,
      item_id,
      enhance,
      qty,
      equip_slot,
      durability,
      bound,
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
      jsonb_build_object(
        'is_equipment', (v_entry->>'is_equipment')::boolean,
        'equip_slot', nullif(v_entry->>'equip_slot', ''),
        'durability', (v_entry->>'durability')::int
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
                     'equip_slot', nullif(e->>'equip_slot', '')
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

revoke all on function public.api_mail_send(text, uuid, text, text, text, bigint, jsonb) from public;
grant execute on function public.api_mail_send(text, uuid, text, text, text, bigint, jsonb) to anon, authenticated;

-- ----------------------------------------------------------------------------
-- 6) api_guild_warehouse_deposit: 귀속 촉매(bound_abyss_crystal) 및 bound=true 아이템 공용 창고 입고 차단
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
  v_req_qty int;
  v_ci public.character_items%rowtype;
  v_is_equip boolean;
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
    if v_elem ? 'character_item_id' and jsonb_typeof(v_elem->'character_item_id') in ('number', 'string') then
      v_req_row_id := (v_elem->>'character_item_id')::bigint;
    elsif v_elem ? 'item_row_id' and jsonb_typeof(v_elem->'item_row_id') in ('number', 'string') then
      v_req_row_id := (v_elem->>'item_row_id')::bigint;
    elsif v_elem ? 'id' and jsonb_typeof(v_elem->'id') in ('number', 'string') and (v_elem->>'id') ~ '^\d+$' then
      v_req_row_id := (v_elem->>'id')::bigint;
    end if;

    v_req_bag_slot := null;
    if v_elem ? 'bag_slot' and jsonb_typeof(v_elem->'bag_slot') in ('number', 'string') then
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
         and not (ci.id = any(v_used_row_ids))
       order by ci.bag_slot asc nulls last, ci.id asc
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
        v_caller_id,
        jsonb_build_object(
          'is_equipment', true,
          'equip_slot', nullif(v_entry->>'equip_slot', '')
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
        'enhance', (v_entry->>'enhance')::int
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

revoke all on function public.api_guild_warehouse_deposit(text, bigint, jsonb) from public;
grant execute on function public.api_guild_warehouse_deposit(text, bigint, jsonb) to anon, authenticated;
