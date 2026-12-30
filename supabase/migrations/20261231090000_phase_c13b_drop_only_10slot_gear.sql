-- ============================================================================
-- 20261231090000_phase_c13b_drop_only_10slot_gear.sql
-- Phase C13-B: 10-슬롯 신규 장비(장갑·부츠·반지·목걸이) 드랍 전용 전환
--   1) 20번째 신규 테이블 생성 0건 (활성 코어 18개 / 물리 19개 상한 엄수)
--   2) api_health: schema_version 갱신, equip_slot_count = 10 유지, shop_catalog_count = 36 복원
--   3) api_shop_buy: 도라 상점 카탈로그를 기존 36종(소모품 18 + 장비 18, 망토 2종 cloak 슬롯 유지)으로
--      한정하고 신규 장갑·부츠·반지·목걸이는 몬스터/보스 드랍 전용으로 전환
--      (C5 혼돈 할증 +20/+35%, C7 성소 수호 결의단 -5% 감면, 잠금 순서 100% 보존)
--
-- [공유 Supabase 불가침 및 멱등성 선언]
-- - 타 앱 보호 테이블 8종은 조회·수정·삭제·권한 변경을 일절 수행하지 않는다.
-- - 모든 함수는 100% 멱등(CREATE OR REPLACE) + SET search_path = public, extensions 명시.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1) api_health: Phase C13-B 스키마 버전 및 상점 36종·10-슬롯 메타 동기화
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
    'schema_version', '20261231090000_phase_c13b_drop_only_10slot_gear',
    'max_players', 20,
    'active_session_ttl_sec', 90,
    'heartbeat_interval_sec', 25,
    'map_count', 12,
    'equip_slot_count', 10,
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
-- 2) api_shop_buy: 도라 상점 카탈로그 36종(소모품 18 + 기본/파수꾼 장비 18) 1:1 동기화
--    - 신규 10-슬롯 장갑·부츠·반지·목걸이는 드랍 전용이므로 상점 판매에서 제외
--    - 망토 2종(ar_cloak_1, cloak_ward)은 10-슬롯 규격('cloak') 유지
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
  v_max_total_rows integer := 150;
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

  -- 서버 권위 상점 카탈로그 조회 (data/items.json SHOP_CATALOG 36종 1:1 동기화)
  select sc.unit_price, sc.stackable, sc.equip_slot
    into v_base_unit_price, v_stackable, v_equip_slot
    from (
      values
        -- 중첩 가능 소모품 (18종)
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
        ('soul_bond_stone',       320::bigint,   true,  null::text),
        ('swift_elixir',          180::bigint,   true,  null::text),
        ('valor_draught',         340::bigint,   true,  null::text),
        ('gale_essence',          340::bigint,   true,  null::text),
        ('arcane_focus_tonic',    340::bigint,   true,  null::text),
        ('form_imprint_scroll',   420::bigint,   true,  null::text),
        -- 비중첩 장비 (18종: 신규 장갑·부츠·반지·목걸이는 드랍 전용)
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

  -- 교착 방지 잠금 순서 준수: characters -> alignments -> character_items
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

  -- 현재 유효한 성소 수호 결의단 소속 여부 확인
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

  -- 혼돈/심연의 혼돈 할증 우선 적용, 비혼돈 수호 결의단 소속 시 5% 감면(9500 bps)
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

-- ----------------------------------------------------------------------------
-- 3) 함수 실행 권한 명시적 회수 및 부여 + PostgREST 스키마 캐시 리로드
-- ----------------------------------------------------------------------------
revoke all on function public.api_health() from public;
revoke all on function public.api_shop_buy(text, text, integer) from public;

grant execute on function public.api_health() to anon, authenticated;
grant execute on function public.api_shop_buy(text, text, integer) to anon, authenticated;

notify pgrst, 'reload schema';
