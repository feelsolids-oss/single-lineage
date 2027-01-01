-- ============================================================================
-- 20270101060000_phase_c21_consignment_market.sql
-- Phase C21: 속삭임 섬 무인 위탁 거래소(장터 게시판) & 에스크로 우편 자동 정산 RPC 4종
--   1) 신규 테이블 생성 0건 (코어 16 / 물리 19 테이블 상한 엄수):
--      기존 public.trades 에 trade_kind('direct' | 'market'), ask_price, fee_cur,
--      buyer_character_id, expires_at, listing_title 컬럼을 멱등 확장하고
--      b_character_id NOT NULL 해제 및 direct/market 분기 무결성 CHECK 제약을 보강한다.
--   2) 위탁 등록 시점 에스크로 격리(api_market_register):
--      안전지대(속삭임 섬) 위치 검증 + 미장착·비귀속·미잠금(🔒 해제) 검증 후
--      character_items 에서 즉시 차감하여 trade_items 에스크로(enhance·affix_id 보존)로 이동.
--      수수료는 기본 5%(500 bps) 소각이며 비혼돈(성향 300+) 성소 수호 결의단원은 3%(300 bps) 적용.
--   3) 즉시 구매 및 우편 정산(api_market_buy):
--      trades 행 FOR UPDATE 직렬화 + 본인 매물 구매 차단 + 구매자 가방 50슬롯 검증 후
--      구매자 크로니아 차감 및 아이템 지급, 판매 대금(희망가 - 소각 수수료)은
--      기존 에스크로 우편함(public.mails, 발신 '속삭임 섬 위탁 거래소')으로 무경합 즉시 발송.
--   4) 등록 취소·만료 회수(api_market_cancel) 및 무잠금 장터 조회(api_market_list).
--   5) api_health: Phase C21 스키마 버전 및 위탁 거래소 메타 노출 (C1~C20 메타 100% 보존).
--
-- [공유 Supabase 불가침 및 멱등성 선언]
-- - 타 앱 보호 테이블 8종은 조회·수정·삭제·권한 변경을 일절 수행하지 않는다.
-- - 신규 테이블 생성 0건, 모든 DDL/함수는 100% 멱등(ADD COLUMN IF NOT EXISTS / DROP CONSTRAINT IF EXISTS / CREATE OR REPLACE).
-- - 모든 SECURITY DEFINER 함수는 SET search_path = public, extensions 를 명시한다.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 0) public.trades 위탁 거래소(trade_kind = 'market') 겸용 멱등 스키마·제약·부분 인덱스 확장
-- ----------------------------------------------------------------------------
alter table public.trades
  alter column b_character_id drop not null;

alter table public.trades
  add column if not exists trade_kind text not null default 'direct',
  add column if not exists ask_price bigint not null default 0,
  add column if not exists fee_cur bigint not null default 0,
  add column if not exists buyer_character_id uuid references public.characters(id) on delete set null,
  add column if not exists expires_at timestamptz,
  add column if not exists listing_title text not null default '';

alter table public.trades
  drop constraint if exists trades_trade_kind_check;

alter table public.trades
  add constraint trades_trade_kind_check
  check (trade_kind in ('direct', 'market'));

alter table public.trades
  drop constraint if exists trades_market_price_non_negative_check;

alter table public.trades
  add constraint trades_market_price_non_negative_check
  check (ask_price >= 0 and fee_cur >= 0 and fee_cur <= ask_price);

alter table public.trades
  drop constraint if exists trades_status_check;

alter table public.trades
  add constraint trades_status_check
  check (
    status in (
      'requested',
      'active',
      'pending',
      'open',
      'locked',
      'completed',
      'done',
      'cancelled',
      'listed',
      'sold',
      'expired'
    )
  );

alter table public.trades
  drop constraint if exists trades_no_self_trade_check;

alter table public.trades
  add constraint trades_no_self_trade_check
  check (
    (
      trade_kind = 'market'
      and (b_character_id is null or a_character_id <> b_character_id)
      and (buyer_character_id is null or a_character_id <> buyer_character_id)
    )
    or (
      trade_kind = 'direct'
      and b_character_id is not null
      and a_character_id <> b_character_id
      and (
        initiator_character_id is null
        or partner_character_id is null
        or initiator_character_id <> partner_character_id
      )
    )
  );

create index if not exists idx_trades_market_room_listed
  on public.trades (room_code, created_at desc)
  where trade_kind = 'market' and status = 'listed';

create index if not exists idx_trades_market_seller
  on public.trades (a_character_id, created_at desc)
  where trade_kind = 'market';

-- ----------------------------------------------------------------------------
-- 1) api_health: Phase C21 스키마 버전 및 무인 위탁 거래소 메타 노출 (C1~C20 보존)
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
    'schema_version', '20270101060000_phase_c21_consignment_market',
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
-- 2) api_market_list: 읽기 전용(잠금 0건) 월드 위탁 매물 및 내 위탁 현황 조회 RPC
-- ----------------------------------------------------------------------------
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

-- ----------------------------------------------------------------------------
-- 3) api_market_register: 안전지대 위탁 등록 및 에스크로 격리 RPC
-- ----------------------------------------------------------------------------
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
      'error', '희망 판매가는 10 ~ 500,000,000 크로니아 사이여야 합니다.'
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

  -- 대상 가방 아이템 탐색 (character_item_id -> bag_slot -> item_id+enhance+affix_id 우선순위)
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
    or coalesce(v_target.bag_slot, -1) between 50 and 99
  );

  if v_is_equip and v_req_qty <> 1 then
    return jsonb_build_object('ok', false, 'code', 'INVALID_QTY', 'error', '장비 아이템은 1개 단위로만 위탁 등록할 수 있습니다.');
  end if;

  if v_target.qty < v_req_qty then
    return jsonb_build_object('ok', false, 'code', 'INSUFFICIENT_ITEM_QTY', 'error', '보유 수량이 부족합니다.');
  end if;

  -- 수수료 계산 (비혼돈 성소 수호 결의단원 3%, 기본 5%)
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

  -- 가방에서 즉시 차감 (에스크로 격리)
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
    affix_id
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
    case when v_is_equip then v_target.affix_id else null end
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

-- ----------------------------------------------------------------------------
-- 4) api_market_buy: 위탁 매물 즉시 구매 & 판매자 에스크로 우편 정산 RPC
-- ----------------------------------------------------------------------------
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

  -- 락 계층 고정: 1) trades(id) -> 2) 구매자 characters(id) -> 3) 구매자 character_items(id ASC)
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
      'error', '보유 크로니아가 부족합니다.'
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
      v_clean_affix,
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

  -- 구매자 크로니아 차감 및 위탁 거래 완료 기록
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

  -- 판매자 에스크로 정산 우편 발송 (판매자 캐릭터 행 무잠금 -> 사냥 중 저장 경합 0건)
  v_net_proceeds := greatest(0, v_trade.ask_price - v_trade.fee_cur);
  v_affix_prefix := case v_clean_affix
    when 'keen' then '예리한 '
    when 'fierce' then '맹공의 '
    when 'sturdy' then '견고한 '
    when 'vital' then '생명의 '
    when 'arcane' then '비전의 '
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
    '속삭임 섬 위탁 거래소에 등록하신 [%s] 매물이 [%s] 영웅에게 즉시 판매되었습니다.%s판매가: %s 크로니아 / 정산 수수료(소각): -%s 크로니아 / 정산 지급액: %s 크로니아',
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

-- ----------------------------------------------------------------------------
-- 5) api_market_cancel: 본인 위탁 매물 취소·만료 회수 RPC (수수료 0, 감정 옵션 보존)
-- ----------------------------------------------------------------------------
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
      v_clean_affix,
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
    'affix_id', v_clean_affix,
    'cur', v_seller.cur,
    'items', v_items,
    'warehouse', v_warehouse,
    'server_time', v_now
  );
end;
$$;

-- ----------------------------------------------------------------------------
-- 6) 실행 권한 명시적 회수·부여 및 PostgREST 스키마 캐시 리로드
-- ----------------------------------------------------------------------------
revoke all on function public.api_health() from public;
revoke all on function public.api_market_list(text, integer) from public;
revoke all on function public.api_market_register(text, jsonb, bigint) from public;
revoke all on function public.api_market_buy(text, uuid) from public;
revoke all on function public.api_market_cancel(text, uuid) from public;

grant execute on function public.api_health() to anon, authenticated;
grant execute on function public.api_market_list(text, integer) to anon, authenticated;
grant execute on function public.api_market_register(text, jsonb, bigint) to anon, authenticated;
grant execute on function public.api_market_buy(text, uuid) to anon, authenticated;
grant execute on function public.api_market_cancel(text, uuid) to anon, authenticated;

notify pgrst, 'reload schema';
