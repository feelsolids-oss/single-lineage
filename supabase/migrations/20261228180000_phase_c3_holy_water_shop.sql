-- ============================================================================
-- 20261228180000_phase_c3_holy_water_shop.sql
-- 발트라 연대기 Phase C3: 축성 소모품 정화의 성수(holy_water) 도라 상점 서버 권위 카탈로그 등록
-- - 재실행 가능한 100% 멱등(Idempotent) SQL (2회 연속 실행 시 오류 0건)
-- - 모든 SECURITY DEFINER 함수는 SET search_path = public, extensions 고정
-- - 기존 과거 마이그레이션 무수정 원칙 준수 (신규 타임스탬프 마이그레이션 추가, 신규 테이블 증설 0건)
-- - GOWON 공유 프로젝트 내 타 앱 보호 테이블(8종)은 절대 건드리지 않음:
--   gowon_accounts, gowon_rankings, gowon_lounge_chats, gowon_monthly_entries,
--   gowon_monthly_claims, gowon_attendance_claims, user_coupons, eosa_players
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1) api_health: 스키마 버전 갱신 (상점 1~999 대량 구매·Lv.60·+30 강화·파티 180% 메타 유지)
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
    'schema_version', '20261228180000_phase_c3_holy_water_shop',
    'max_players', 20,
    'active_session_ttl_sec', 90,
    'heartbeat_interval_sec', 25,
    'shop_max_bulk_qty', 999,
    'max_enhance', 30,
    'max_level', 60,
    'party_exp_bonus_pct', jsonb_build_object('1', 100, '2', 130, '3', 155, '4', 180)
  );
end;
$$;

-- ----------------------------------------------------------------------------
-- 2) api_shop_buy: 도라의 잡화 상점 서버 권위 대량 구매(1~999) 카탈로그에
--    정화의 성수(holy_water, 260 크로니아) 동기화 등록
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
  v_item_id text := trim(coalesce(p_item_id, ''));
  v_unit_price bigint;
  v_stackable boolean;
  v_equip_slot text;
  v_max_bulk_qty integer := 999;
  v_max_stack integer := 9999;
  v_max_total_rows integer := 150;
  v_total_cost bigint;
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
  -- 1) 세션 검증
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

  -- 2) 정수 수량 기본 검증
  if p_qty is null or p_qty < 1 then
    return jsonb_build_object(
      'ok', false,
      'code', 'INVALID_QTY',
      'error', 'Quantity must be an integer >= 1'
    );
  end if;

  -- 3) 서버 권위 상점 카탈로그 조회 (data/items.json SHOP_CATALOG 1:1 동기화)
  select sc.unit_price, sc.stackable, sc.equip_slot
    into v_unit_price, v_stackable, v_equip_slot
    from (
      values
        -- 중첩 가능 소모품 (12종)
        ('red_potion',            45::bigint,    true,  null::text),
        ('conc_potion',           140::bigint,   true,  null::text),
        ('teleport_scroll',       105::bigint,   true,  null::text),
        ('return_scroll',         145::bigint,   true,  null::text),
        ('whisper_return_scroll', 150::bigint,   true,  null::text),
        ('random_leap_scroll',    115::bigint,   true,  null::text),
        ('weapon_scroll',         2600::bigint,  true,  null::text),
        ('armor_scroll',          2000::bigint,  true,  null::text),
        ('haste_potion',          320::bigint,   true,  null::text),
        ('holy_water',            260::bigint,   true,  null::text),
        ('blessed_scroll',        13500::bigint, true,  null::text),
        ('poly_scroll',           540::bigint,   true,  null::text),
        -- 비중첩 장비 (18종)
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
        ('ar_cloak_1',            500::bigint,   false, 'sub'::text),
        ('cloak_ward',            3400::bigint,  false, 'sub'::text)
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

  -- 4) 아이템 유형별 수량 상한 검증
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

  -- 5) 캐릭터 및 인벤토리 행 잠금 (일관된 잠금 순서: characters -> character_items)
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

  perform 1
    from public.character_items ci
   where ci.character_id = v_char.id
   for update;

  -- 6) 오버플로우 없는 총액 계산 및 보유 크로니아 검증
  v_total_cost := v_unit_price * p_qty::bigint;

  if v_total_cost <= 0 or v_char.cur < v_total_cost then
    return jsonb_build_object(
      'ok', false,
      'code', 'INSUFFICIENT_CUR',
      'cur', v_char.cur,
      'required_cur', v_total_cost,
      'unit_price', v_unit_price,
      'qty', p_qty,
      'error', 'Insufficient currency for shop purchase'
    );
  end if;

  select count(*)::int
    into v_total_rows
    from public.character_items ci
   where ci.character_id = v_char.id;

  -- 7) 인벤토리 슬롯 / 스택 한도 검증 및 지급
  if v_stackable then
    select coalesce(sum(ci.qty), 0)::int
      into v_existing_item_qty
      from public.character_items ci
     where ci.character_id = v_char.id
       and ci.equipped = false
       and ci.equip_slot is null
       and ci.enhance = 0
       and ci.bound = false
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
        'error', 'Item stack capacity exceeded'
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
        bound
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
        false
      )
      returning id, bag_slot, qty
        into v_item_row_id, v_assigned_slot, v_new_qty;
    end if;
  else
    -- 비중첩 장비: bag_slot 50..99 빈 슬롯 1칸 할당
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
      bound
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
      false
    )
    returning id, bag_slot, qty
      into v_item_row_id, v_assigned_slot, v_new_qty;
  end if;

  -- 8) 보유 크로니아 원자 차감
  update public.characters
     set cur = cur - v_total_cost,
         updated_at = v_now
   where id = v_char.id
   returning cur
     into v_after_cur;

  -- 9) 감사 로그 기록
  insert into public.audit_log (rpc_name, actor_character_id, payload, ok)
  values (
    'api_shop_buy',
    v_char.id,
    jsonb_build_object(
      'item_id', v_item_id,
      'qty', p_qty,
      'unit_price', v_unit_price,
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
    'unit_price', v_unit_price,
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

-- ----------------------------------------------------------------------------
-- 3) 함수 실행 권한 정리 (PUBLIC 회수 -> anon, authenticated 만 허용)
-- ----------------------------------------------------------------------------
revoke all on function public.api_health() from public;
revoke all on function public.api_shop_buy(text, text, integer) from public;

grant execute on function public.api_health() to anon, authenticated;
grant execute on function public.api_shop_buy(text, text, integer) to anon, authenticated;

-- ----------------------------------------------------------------------------
-- 4) PostgREST 스키마 캐시 즉시 리로드
-- ----------------------------------------------------------------------------
notify pgrst, 'reload schema';
