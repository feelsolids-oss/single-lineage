-- ============================================================================
-- 0006_economy_and_legendary_cap.sql
-- 발트라 연대기 Stage 3 경제·Lv.40 확장 저장 호환성 및 전설 드롭 계정당 1일 1회 서버 권위 제한
-- - 재실행 가능한 멱등(Idempotent) SQL
-- - GOWON 공유 프로젝트 내 타 앱 테이블은 절대 건드리지 않음
-- ============================================================================

-- 1) Lv.40 및 고강화 스키마 제약조건 멱등 정비
alter table public.characters
  drop constraint if exists characters_level_check;

alter table public.characters
  add constraint characters_level_check
  check (level between 1 and 40);

alter table public.character_items
  drop constraint if exists character_items_enhance_check;

alter table public.character_items
  add constraint character_items_enhance_check
  check (enhance between 0 and 15);

-- 2) 전설 드롭 계정당 1일 1회(UTC 일자 버킷) 제한 테이블 및 RLS
create table if not exists public.legendary_drop_claims (
  id bigserial primary key,
  user_id uuid not null,
  account_id uuid references public.accounts(id) on delete cascade,
  character_id uuid references public.characters(id) on delete set null,
  item_id text not null check (char_length(trim(item_id)) between 1 and 64),
  monster_id text,
  claim_day date not null default ((now() at time zone 'UTC')::date),
  claimed_at timestamptz not null default now(),
  constraint uq_legendary_drop_claims_user_day unique (user_id, claim_day)
);

create index if not exists idx_legendary_drop_claims_account_id
  on public.legendary_drop_claims (account_id);

create index if not exists idx_legendary_drop_claims_character_id
  on public.legendary_drop_claims (character_id);

-- 클라이언트 임의 INSERT/UPDATE/DELETE 원천 차단 및 RLS 활성화
revoke all on table public.legendary_drop_claims from public, anon, authenticated;
revoke all on sequence public.legendary_drop_claims_id_seq from public, anon, authenticated;
grant select on table public.legendary_drop_claims to authenticated;

alter table public.legendary_drop_claims enable row level security;

drop policy if exists legendary_drop_claims_select_own on public.legendary_drop_claims;
create policy legendary_drop_claims_select_own
  on public.legendary_drop_claims
  for select
  to authenticated
  using ((select auth.uid()) = user_id);

-- 3) api_health 버전 갱신 (기존 ok=true 하위 호환 100% 유지)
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
    'schema_version', '0006_economy_and_legendary_cap'
  );
end;
$$;

-- 4) api_save_progress 갱신: Lv.1..40 다단 레벨업·Lv.40 EXP 곡선·튜닝된 크로니아·강화 상한 지원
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

  -- 2) level 검증: 1..40 범위 및 단조 비감소(현재 level <= 새 level <= 40)
  if p_patch ? 'level' then
    begin
      if jsonb_typeof(p_patch->'level') = 'number' then
        v_tmp_int := (p_patch->>'level')::int;
        if v_tmp_int between 1 and 40 and v_tmp_int >= v_char.level then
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

  -- 3) exp 검증: Stage 3 Lv.40 곡선(요구치 ~1.45M, 누적 ~15.5M) 수용 (최대 50,000,000)
  if p_patch ? 'exp' then
    begin
      if jsonb_typeof(p_patch->'exp') = 'number' then
        v_tmp_bigint := round((p_patch->>'exp')::numeric)::bigint;
        if v_tmp_bigint >= 0
           and v_tmp_bigint <= 50000000
           and (v_tmp_bigint - v_char.exp) <= 20000000 then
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

  -- 4) cur / warehouse_cur 검증: Stage 3 후반 크로니아 경제 수용 (1회 저장 증분 <= 20,000,000)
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

  -- 6) last_x / last_y 검증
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

  -- 9) client_prefs 검증: jsonb object (8192바이트 이하)
  if p_patch ? 'client_prefs' then
    if jsonb_typeof(p_patch->'client_prefs') = 'object'
       and octet_length((p_patch->'client_prefs')::text) <= 8192 then
      v_new_client_prefs := p_patch->'client_prefs';
      v_accepted := array_append(v_accepted, 'client_prefs');
    else
      v_rejected := array_append(v_rejected, 'client_prefs');
    end if;
  end if;

  -- 10) items 검증 및 원자적 교체 (enhance 0..15 허용)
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

          if v_item_enhance < 0 or v_item_enhance > 15 then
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

-- 5) 서버 권위 전설 드롭 쿨다운 조회 RPC
create or replace function public.api_get_legendary_cooldown(
  p_token text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_clean_token text := nullif(trim(coalesce(p_token, '')), '');
  v_token_hash text;
  v_char record;
  v_user_id uuid;
  v_now timestamptz := now();
  v_today date := (v_now at time zone 'UTC')::date;
  v_next_reset timestamptz := ((v_today + 1)::timestamp at time zone 'UTC');
  v_secs_to_reset int := greatest(1, ceil(extract(epoch from (v_next_reset - v_now)))::int);
  v_today_claim record;
begin
  if v_clean_token is not null then
    v_token_hash := encode(digest(convert_to(v_clean_token, 'UTF8'), 'sha256'), 'hex');
    select c.id, c.account_id
      into v_char
      from public.sessions s
      join public.characters c on c.id = s.character_id
     where s.token_hash = v_token_hash
       and s.expires_at > v_now
       and c.deleted_at is null
     limit 1;

    if not found then
      return jsonb_build_object(
        'ok', false,
        'code', 'INVALID_SESSION',
        'error', 'Invalid or expired session token'
      );
    end if;

    v_user_id := coalesce(v_char.account_id, v_char.id);
  else
    v_user_id := (select auth.uid());
    if v_user_id is null then
      return jsonb_build_object(
        'ok', false,
        'code', 'AUTH_REQUIRED',
        'error', 'Authentication required'
      );
    end if;
  end if;

  select ldc.item_id, ldc.claimed_at
    into v_today_claim
    from public.legendary_drop_claims ldc
   where ldc.user_id = v_user_id
     and ldc.claim_day = v_today
   limit 1;

  if found then
    return jsonb_build_object(
      'ok', true,
      'can_claim', false,
      'claimed_today', true,
      'last_item_id', v_today_claim.item_id,
      'last_claimed_at', v_today_claim.claimed_at,
      'next_reset_at', v_next_reset,
      'remaining_seconds', v_secs_to_reset
    );
  end if;

  return jsonb_build_object(
    'ok', true,
    'can_claim', true,
    'claimed_today', false,
    'last_item_id', null,
    'last_claimed_at', null,
    'next_reset_at', v_next_reset,
    'remaining_seconds', 0
  );
end;
$$;

-- 6) 서버 권위 전설 드롭 원자적 획득 승인·차단 RPC (계정당 UTC 1일 1회)
create or replace function public.api_claim_legendary_drop(
  p_item_id text,
  p_monster_id text default null,
  p_token text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_clean_token text := nullif(trim(coalesce(p_token, '')), '');
  v_token_hash text;
  v_item_id text := trim(coalesce(p_item_id, ''));
  v_monster_id text := nullif(trim(coalesce(p_monster_id, '')), '');
  v_char record;
  v_user_id uuid;
  v_account_id uuid := null;
  v_character_id uuid := null;
  v_now timestamptz := now();
  v_today date := (v_now at time zone 'UTC')::date;
  v_next_reset timestamptz := ((v_today + 1)::timestamp at time zone 'UTC');
  v_secs_to_reset int := greatest(1, ceil(extract(epoch from (v_next_reset - v_now)))::int);
  v_inserted record;
  v_existing record;
begin
  if v_clean_token is not null then
    v_token_hash := encode(digest(convert_to(v_clean_token, 'UTF8'), 'sha256'), 'hex');
    select c.id, c.account_id
      into v_char
      from public.sessions s
      join public.characters c on c.id = s.character_id
     where s.token_hash = v_token_hash
       and s.expires_at > v_now
       and c.deleted_at is null
     limit 1;

    if not found then
      return jsonb_build_object(
        'ok', false,
        'allowed', false,
        'can_claim', false,
        'code', 'INVALID_SESSION',
        'error', 'Invalid or expired session token'
      );
    end if;

    v_user_id := coalesce(v_char.account_id, v_char.id);
    v_account_id := v_char.account_id;
    v_character_id := v_char.id;
  else
    v_user_id := (select auth.uid());
    if v_user_id is null then
      return jsonb_build_object(
        'ok', false,
        'allowed', false,
        'can_claim', false,
        'code', 'AUTH_REQUIRED',
        'error', 'Authentication required'
      );
    end if;
  end if;

  if v_item_id = '' or char_length(v_item_id) > 64 or v_item_id !~ '^[a-z0-9_]+$' then
    return jsonb_build_object(
      'ok', false,
      'allowed', false,
      'can_claim', false,
      'code', 'INVALID_ITEM_ID',
      'error', 'Valid item_id is required'
    );
  end if;

  insert into public.legendary_drop_claims (
    user_id,
    account_id,
    character_id,
    item_id,
    monster_id,
    claim_day,
    claimed_at
  )
  values (
    v_user_id,
    v_account_id,
    v_character_id,
    v_item_id,
    v_monster_id,
    v_today,
    v_now
  )
  on conflict (user_id, claim_day) do nothing
  returning id, item_id, claimed_at
    into v_inserted;

  if found and v_inserted.id is not null then
    insert into public.audit_log (rpc_name, actor_character_id, payload, ok)
    values (
      'api_claim_legendary_drop',
      v_character_id,
      jsonb_build_object(
        'user_id', v_user_id,
        'item_id', v_item_id,
        'monster_id', v_monster_id,
        'claim_day', v_today
      ),
      true
    );

    return jsonb_build_object(
      'ok', true,
      'allowed', true,
      'can_claim', false,
      'claimed_today', true,
      'item_id', v_inserted.item_id,
      'claimed_at', v_inserted.claimed_at,
      'next_reset_at', v_next_reset,
      'remaining_seconds', v_secs_to_reset
    );
  end if;

  select ldc.item_id, ldc.claimed_at
    into v_existing
    from public.legendary_drop_claims ldc
   where ldc.user_id = v_user_id
     and ldc.claim_day = v_today
   limit 1;

  return jsonb_build_object(
    'ok', true,
    'allowed', false,
    'can_claim', false,
    'claimed_today', true,
    'reason', 'DAILY_CAP_REACHED',
    'last_item_id', v_existing.item_id,
    'last_claimed_at', v_existing.claimed_at,
    'next_reset_at', v_next_reset,
    'remaining_seconds', v_secs_to_reset
  );
end;
$$;

-- 7) RPC 실행 권한 설정: PUBLIC 회수 후 anon 및 authenticated 부여
revoke all on function public.api_health() from public;
revoke all on function public.api_save_progress(text, jsonb) from public;
revoke all on function public.api_get_legendary_cooldown(text) from public;
revoke all on function public.api_claim_legendary_drop(text, text, text) from public;

grant execute on function public.api_health() to anon, authenticated;
grant execute on function public.api_save_progress(text, jsonb) to anon, authenticated;
grant execute on function public.api_get_legendary_cooldown(text) to anon, authenticated;
grant execute on function public.api_claim_legendary_drop(text, text, text) to anon, authenticated;
