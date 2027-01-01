-- ============================================================================
-- 20270102004500_phase_c30_gm_operator_console_and_isolation.sql
-- 발트라 연대기 Phase C30: 테스트용 운영자(is_gm) 전용 콘솔 RPC 및 경제·소셜·랭킹 철저 격리
-- - 재실행 가능한 100% 멱등(Idempotent) SQL (2회 연속 실행 시 오류 0건)
-- - 모든 SECURITY DEFINER 함수는 SET search_path = public, extensions 고정
-- - GOWON 공유 프로젝트 내 타 앱 보호 테이블(8종)은 절대 건드리지 않음:
--   gowon_accounts, gowon_rankings, gowon_lounge_chats, gowon_monthly_entries,
--   gowon_monthly_claims, gowon_attendance_claims, user_coupons, eosa_players
-- - 신규 테이블 추가 0건 (기존 public.characters 에 is_gm boolean 컬럼만 멱등 추가)
-- - 격리 불변식:
--   1) 운영자(is_gm = true) 보유 모든 character_items 는 DB 트리거로 항상 bound = true 강제
--   2) 1:1 거래(trades/trade_items), 무인 위탁 거래소(등록·구매), 우편(mails),
--      결의단·공용 창고(guilds/guild_members/guild_warehouse_items), 파티(parties/party_members)는
--      DB 트리거 레벨에서 운영자 참여(발신·수신·구매·판매·입출고·초대)를 물리적으로 100% 차단
--   3) PvP 교전 및 혼돈 현상금(api_pvp_attack) 양방향 차단, 전투력/레벨/뎅 랭킹(api_ranking_top) 및
--      증명의 탑 랭킹(api_proof_tower_rankings)에서 운영자 자동 제외
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1) public.characters 운영자 식별 플래그 컬럼 멱등 추가 및 인덱스
-- ----------------------------------------------------------------------------
alter table public.characters
  add column if not exists is_gm boolean not null default false;

create index if not exists idx_characters_room_non_gm_power
  on public.characters (room_code, power_score desc)
  where deleted_at is null and is_gm = false;

-- 기존 운영자 캐릭터 보유 아이템 귀속(bound = true) 멱등 보정
do $$
begin
  if exists (
    select 1
      from information_schema.columns
     where table_schema = 'public'
       and table_name = 'characters'
       and column_name = 'is_gm'
  ) then
    update public.character_items ci
       set bound = true
      from public.characters c
     where c.id = ci.character_id
       and c.is_gm = true
       and ci.bound is distinct from true;
  end if;
end;
$$;

-- ----------------------------------------------------------------------------
-- 2) DB 커널 레벨 운영자 경제·소셜 물리 격리 보조 함수 및 트리거 8종
-- ----------------------------------------------------------------------------
create or replace function public.is_gm_character_id(p_character_id uuid)
returns boolean
language sql
stable
set search_path = public
as $$
  select coalesce(
    (select c.is_gm from public.characters c where c.id = p_character_id limit 1),
    false
  );
$$;

create or replace function public.gm_resolve_item_slot(p_item_id text)
returns text
language sql
immutable
set search_path = public
as $$
  select case trim(coalesce(p_item_id, ''))
    when 'red_potion' then 'consumable'
    when 'conc_potion' then 'consumable'
    when 'teleport_scroll' then 'consumable'
    when 'return_scroll' then 'consumable'
    when 'whisper_return_scroll' then 'consumable'
    when 'random_leap_scroll' then 'consumable'
    when 'weapon_scroll' then 'consumable'
    when 'armor_scroll' then 'consumable'
    when 'haste_potion' then 'consumable'
    when 'blessed_scroll' then 'consumable'
    when 'poly_scroll' then 'consumable'
    when 'tome_ironwall_roar' then 'consumable'
    when 'tome_spirit_pierce_arrow' then 'consumable'
    when 'tome_holy_light_judgment' then 'consumable'
    when 'tome_abyss_fang' then 'consumable'
    when 'soul_bond_stone' then 'consumable'
    when 'contract_ash_wolf' then 'consumable'
    when 'contract_bone_sentinel' then 'consumable'
    when 'contract_wind_spirit' then 'consumable'
    when 'contract_ember_spirit' then 'consumable'
    when 'swift_elixir' then 'consumable'
    when 'valor_draught' then 'consumable'
    when 'gale_essence' then 'consumable'
    when 'arcane_focus_tonic' then 'consumable'
    when 'form_imprint_scroll' then 'consumable'
    when 'identify_scroll' then 'consumable'
    when 'arcane_leap_scroll' then 'consumable'
    when 'ancient_dragon_relic' then 'material'
    when 'star_iron' then 'material'
    when 'ash_iron_ore' then 'material'
    when 'mutated_beast_hide' then 'material'
    when 'ancient_bone_shard' then 'material'
    when 'hellfire_ember' then 'material'
    when 'arcane_parchment_scrap' then 'material'
    when 'bound_abyss_crystal' then 'material'
    when 'abyssal_bone_shard' then 'material'
    when 'black_wyrm_scale' then 'material'
    when 'archwyrm_flame_heart' then 'material'
    when 'wp_knight_1' then 'weapon'
    when 'wp_elf_1' then 'weapon'
    when 'wp_wiz_1' then 'weapon'
    when 'wp_dark_1' then 'weapon'
    when 'wp_knight_2' then 'weapon'
    when 'wp_elf_2' then 'weapon'
    when 'wp_wiz_2' then 'weapon'
    when 'wp_dark_2' then 'weapon'
    when 'sword_oath' then 'weapon'
    when 'wp_elf_3' then 'weapon'
    when 'wp_wiz_3' then 'weapon'
    when 'dual_obsidian' then 'weapon'
    when 'sword_judgment' then 'weapon'
    when 'sword_hellfire' then 'weapon'
    when 'bow_abyss' then 'weapon'
    when 'staff_ember' then 'weapon'
    when 'dual_thunder' then 'weapon'
    when 'craft_sword_ashforged' then 'weapon'
    when 'craft_bow_ironwood' then 'weapon'
    when 'craft_staff_ashbone' then 'weapon'
    when 'craft_dual_fangblade' then 'weapon'
    when 'bonecarved_greatsword' then 'weapon'
    when 'bonecarved_longbow' then 'weapon'
    when 'wraithbone_staff' then 'weapon'
    when 'shadowbone_twinblade' then 'weapon'
    when 'ar_helm_1' then 'helm'
    when 'ar_elfcap_1' then 'helm'
    when 'ar_hood_1' then 'helm'
    when 'ar_mask_1' then 'helm'
    when 'helm_warden' then 'helm'
    when 'helm_tomblord' then 'helm'
    when 'craft_helm_ashguard' then 'helm'
    when 'ancient_skull_helm' then 'helm'
    when 'wyrmscale_crest_helm' then 'helm'
    when 'ar_chain_1' then 'armor'
    when 'ar_tunic_1' then 'armor'
    when 'ar_robe_1' then 'armor'
    when 'ar_leather_1' then 'armor'
    when 'armor_warden' then 'armor'
    when 'ar_armor_hero' then 'armor'
    when 'armor_goldplate' then 'armor'
    when 'craft_armor_hellforged' then 'armor'
    when 'ancient_bone_armor' then 'armor'
    when 'wyrmscale_plate_armor' then 'armor'
    when 'ar_shield_1' then 'sub'
    when 'ar_sub_hero' then 'sub'
    when 'craft_sub_boneward' then 'sub'
    when 'craft_sub_ember_talisman' then 'sub'
    when 'archwyrm_heart_aegis' then 'sub'
    when 'ar_cloak_1' then 'cloak'
    when 'ar_mcloak_1' then 'cloak'
    when 'cloak_ward' then 'cloak'
    when 'cloak_abyss_veil' then 'cloak'
    when 'ar_gloves_1' then 'gloves'
    when 'gloves_warden' then 'gloves'
    when 'gloves_wyrm_grip' then 'gloves'
    when 'ar_boots_1' then 'boots'
    when 'boots_warden' then 'boots'
    when 'boots_ash_strider' then 'boots'
    when 'ring_iron_oath' then 'ring'
    when 'ring_ember_ruby' then 'ring'
    when 'ring_abyss_seal' then 'ring'
    when 'neck_whisper_charm' then 'necklace'
    when 'neck_warden_pendant' then 'necklace'
    when 'neck_archwyrm_fang' then 'necklace'
    else null
  end;
$$;

-- 2-A) 운영자 보유 아이템 무조건 귀속(bound = true) 강제 트리거
create or replace function public.trg_fn_gm_force_bound_character_items()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if public.is_gm_character_id(new.character_id) then
    new.bound := true;
  end if;
  return new;
end;
$$;

drop trigger if exists trg_gm_force_bound_character_items on public.character_items;
create trigger trg_gm_force_bound_character_items
  before insert or update on public.character_items
  for each row
  execute function public.trg_fn_gm_force_bound_character_items();

-- 2-B) 1:1 거래 및 무인 위탁 거래소(trades / trade_items) 운영자 양방향 차단 트리거
create or replace function public.trg_fn_gm_block_trades()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if public.is_gm_character_id(new.a_character_id)
     or public.is_gm_character_id(new.b_character_id)
     or public.is_gm_character_id(new.initiator_character_id)
     or public.is_gm_character_id(new.partner_character_id)
     or public.is_gm_character_id(new.buyer_character_id) then
    raise exception 'GM_ISOLATION_FORBIDDEN: 운영자 테스트 캐릭터는 1:1 거래 및 위탁 거래소를 이용할 수 없습니다.'
      using errcode = 'P0001';
  end if;
  return new;
end;
$$;

drop trigger if exists trg_gm_block_trades on public.trades;
create trigger trg_gm_block_trades
  before insert or update on public.trades
  for each row
  execute function public.trg_fn_gm_block_trades();

create or replace function public.trg_fn_gm_block_trade_items()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if public.is_gm_character_id(new.from_character_id)
     or public.is_gm_character_id(new.owner_character_id) then
    raise exception 'GM_ISOLATION_FORBIDDEN: 운영자 테스트 아이템은 거래 또는 위탁 등록할 수 없습니다.'
      using errcode = 'P0001';
  end if;
  return new;
end;
$$;

drop trigger if exists trg_gm_block_trade_items on public.trade_items;
create trigger trg_gm_block_trade_items
  before insert or update on public.trade_items
  for each row
  execute function public.trg_fn_gm_block_trade_items();

-- 2-C) 우편 발송·수신(mails) 운영자 양방향 차단 트리거 (아이템 + 뎅 첨부 원천 차단)
create or replace function public.trg_fn_gm_block_mails()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if public.is_gm_character_id(new.from_character_id)
     or public.is_gm_character_id(new.to_character_id)
     or public.is_gm_character_id(new.sender_character_id)
     or public.is_gm_character_id(new.recipient_character_id) then
    raise exception 'GM_ISOLATION_FORBIDDEN: 운영자 테스트 캐릭터는 일반 유저와 우편을 주고받을 수 없습니다.'
      using errcode = 'P0001';
  end if;
  return new;
end;
$$;

drop trigger if exists trg_gm_block_mails on public.mails;
create trigger trg_gm_block_mails
  before insert or update on public.mails
  for each row
  execute function public.trg_fn_gm_block_mails();

-- 2-D) 결의단 및 결의단 공용 창고(guilds / guild_members / guild_warehouse_items) 운영자 차단 트리거
create or replace function public.trg_fn_gm_block_guilds()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if public.is_gm_character_id(new.master_character_id)
     or public.is_gm_character_id(new.leader_character_id) then
    raise exception 'GM_ISOLATION_FORBIDDEN: 운영자 테스트 캐릭터는 결의단을 창설하거나 이끌 수 없습니다.'
      using errcode = 'P0001';
  end if;
  return new;
end;
$$;

drop trigger if exists trg_gm_block_guilds on public.guilds;
create trigger trg_gm_block_guilds
  before insert or update on public.guilds
  for each row
  execute function public.trg_fn_gm_block_guilds();

create or replace function public.trg_fn_gm_block_guild_members()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if public.is_gm_character_id(new.character_id) then
    raise exception 'GM_ISOLATION_FORBIDDEN: 운영자 테스트 캐릭터는 결의단에 가입할 수 없습니다.'
      using errcode = 'P0001';
  end if;
  return new;
end;
$$;

drop trigger if exists trg_gm_block_guild_members on public.guild_members;
create trigger trg_gm_block_guild_members
  before insert or update on public.guild_members
  for each row
  execute function public.trg_fn_gm_block_guild_members();

create or replace function public.trg_fn_gm_block_guild_warehouse_items()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if public.is_gm_character_id(new.deposited_by) then
    raise exception 'GM_ISOLATION_FORBIDDEN: 운영자 테스트 아이템은 결의단 공용 창고에 입고할 수 없습니다.'
      using errcode = 'P0001';
  end if;
  return new;
end;
$$;

drop trigger if exists trg_gm_block_guild_warehouse_items on public.guild_warehouse_items;
create trigger trg_gm_block_guild_warehouse_items
  before insert or update on public.guild_warehouse_items
  for each row
  execute function public.trg_fn_gm_block_guild_warehouse_items();

-- 2-E) 파티(parties / party_members) 운영자 차단 트리거 (파티 경험치·시너지 유출 원천 차단)
create or replace function public.trg_fn_gm_block_parties()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if public.is_gm_character_id(new.leader_character_id) then
    raise exception 'GM_ISOLATION_FORBIDDEN: 운영자 테스트 캐릭터는 파티를 생성할 수 없습니다.'
      using errcode = 'P0001';
  end if;
  return new;
end;
$$;

drop trigger if exists trg_gm_block_parties on public.parties;
create trigger trg_gm_block_parties
  before insert or update on public.parties
  for each row
  execute function public.trg_fn_gm_block_parties();

create or replace function public.trg_fn_gm_block_party_members()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if public.is_gm_character_id(new.character_id)
     or public.is_gm_character_id(new.invited_by) then
    raise exception 'GM_ISOLATION_FORBIDDEN: 운영자 테스트 캐릭터는 일반 유저와 파티를 맺을 수 없습니다.'
      using errcode = 'P0001';
  end if;
  return new;
end;
$$;

drop trigger if exists trg_gm_block_party_members on public.party_members;
create trigger trg_gm_block_party_members
  before insert or update on public.party_members
  for each row
  execute function public.trg_fn_gm_block_party_members();

-- ----------------------------------------------------------------------------
-- 3) api_get_character & api_save_progress: is_gm 플래그 동기화 및 운영자 귀속 강제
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
    coalesce(c.is_gm, false) as is_gm,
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
               'bound', (ci.bound or v_char.is_gm),
               'affix_id', ci.affix_id,
               'identified', coalesce(ci.identified, true),
               'random_stats', coalesce(ci.random_stats, '{}'::jsonb),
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
               'bound', (ci.bound or v_char.is_gm),
               'affix_id', ci.affix_id,
               'identified', coalesce(ci.identified, true),
               'random_stats', coalesce(ci.random_stats, '{}'::jsonb),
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
      'is_gm', v_char.is_gm,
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

          if v_item_bag_slot is not null and (v_item_bag_slot < 0 or v_item_bag_slot > 199) then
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
-- 4) api_ranking_top & api_proof_tower_rankings: 운영자 캐릭터(is_gm = true) 랭킹 제외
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
        and coalesce(c.is_gm, false) = false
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
-- 5) api_pvp_attack: 운영자 캐릭터 양방향 PvP 교전 및 현상금 유출 원천 차단
-- ----------------------------------------------------------------------------
create or replace function public.api_pvp_attack(
  p_session_token text,
  p_target_character_id uuid,
  p_attacker_zone text default null,
  p_target_zone text default null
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
  v_now timestamptz := now();
  v_war record;

  v_attacker public.characters%rowtype;
  v_target public.characters%rowtype;
  v_atk_align public.alignments%rowtype;
  v_tgt_align public.alignments%rowtype;

  v_db_atk_zone text;
  v_db_tgt_zone text;
  v_arg_atk_zone text := nullif(btrim(coalesce(p_attacker_zone, '')), '');
  v_arg_tgt_zone text := nullif(btrim(coalesce(p_target_zone, '')), '');
  v_eff_atk_zone text;
  v_eff_tgt_zone text;

  v_same_party boolean := false;
  v_same_guild boolean := false;
  v_att_guild_id uuid := null;
  v_tgt_guild_id uuid := null;
  v_att_is_holder boolean := false;
  v_tgt_is_holder boolean := false;
  v_is_official_sanctuary_war boolean := false;

  v_atk_stats record;
  v_tgt_stats record;
  v_tgt_max_hp integer := 240;
  v_mitigation numeric;
  v_pvp_dmg_bps integer := 10000;
  v_damage integer := 1;
  v_before_hp integer := 1;
  v_remain_hp integer := 0;
  v_respawn_hp integer := 1;

  v_attacker_prev_score integer := 500;
  v_attacker_prev_grade text := 'neutral';
  v_victim_score integer := 500;
  v_victim_tier text := 'neutral';
  v_victim_grade text := 'neutral';
  v_killer_new_score integer := 500;
  v_killer_new_tier text := 'neutral';
  v_killer_new_grade text := 'neutral';
  v_raw_delta integer := 0;
  v_is_pk boolean := false;
  v_is_just_execution boolean := false;
  v_repeat_kill boolean := false;
  v_new_pk_count integer := 0;
  v_new_lawful_kills integer := 0;

  v_exp_needed bigint := 110;
  v_exp_loss_bps integer := 0;
  v_raw_exp_loss bigint := 0;
  v_exp_lost bigint := 0;
  v_new_target_exp bigint := 0;

  v_bounty_bps integer := 0;
  v_bounty_cap bigint := 0;
  v_bounty_collected bigint := 0;
  v_bounty_payout bigint := 0;
  v_bounty_tax_burned bigint := 0;
  v_bounty_block_reason text := null;
  v_new_target_cur bigint := 0;
  v_new_attacker_cur bigint := 0;
  v_shackle_sec integer := 0;
  v_shackle_until_ms bigint := 0;
  v_target_prefs jsonb;
  v_loot jsonb := jsonb_build_object('dropped', false, 'kind', 'none');
begin
  if v_token = '' then
    return jsonb_build_object('ok', false, 'code', 'INVALID_SESSION', 'reason', 'INVALID_SESSION', 'error', 'INVALID_SESSION');
  end if;

  if p_target_character_id is null then
    return jsonb_build_object('ok', false, 'code', 'INVALID_TARGET', 'reason', 'INVALID_TARGET', 'error', 'INVALID_TARGET');
  end if;

  v_token_hash := encode(extensions.digest(convert_to(v_token, 'UTF8'), 'sha256'), 'hex');

  select c.id
    into v_caller_id
    from public.sessions s
    join public.characters c on c.id = s.character_id
   where s.token_hash = v_token_hash
     and s.expires_at > v_now
     and c.deleted_at is null
   limit 1;

  if v_caller_id is null then
    return jsonb_build_object('ok', false, 'code', 'INVALID_SESSION', 'reason', 'INVALID_SESSION', 'error', 'INVALID_SESSION');
  end if;

  if v_caller_id = p_target_character_id then
    return jsonb_build_object(
      'ok', false,
      'code', 'SELF_ATTACK_NOT_ALLOWED',
      'reason', 'SELF_ATTACK_NOT_ALLOWED',
      'error', 'SELF_ATTACK_NOT_ALLOWED'
    );
  end if;

  perform 1
    from public.characters c
   where c.id in (v_caller_id, p_target_character_id)
     and c.deleted_at is null
   order by c.id asc
     for update;

  select *
    into v_attacker
    from public.characters c
   where c.id = v_caller_id
     and c.deleted_at is null;

  if not found then
    return jsonb_build_object('ok', false, 'code', 'INVALID_SESSION', 'reason', 'INVALID_SESSION', 'error', 'INVALID_SESSION');
  end if;

  select *
    into v_target
    from public.characters c
   where c.id = p_target_character_id
     and c.deleted_at is null;

  if not found or v_target.room_code <> v_attacker.room_code then
    return jsonb_build_object('ok', false, 'code', 'TARGET_NOT_FOUND', 'reason', 'TARGET_NOT_FOUND', 'error', 'TARGET_NOT_FOUND');
  end if;

  -- 운영자 캐릭터 양방향 PvP 및 현상금 정산 격리
  if coalesce(v_attacker.is_gm, false) or coalesce(v_target.is_gm, false) then
    return jsonb_build_object(
      'ok', false,
      'killed', false,
      'code', 'GM_ISOLATION_FORBIDDEN',
      'reason', 'GM_ISOLATION_FORBIDDEN',
      'error', '운영자 테스트 캐릭터와는 PvP 교전 및 현상금 정산을 할 수 없습니다.'
    );
  end if;

  insert into public.alignments (character_id, value, alignment_score, pk_count, lawful_kills)
  values
    (v_attacker.id, 500, 500, 0, 0),
    (v_target.id, 500, 500, 0, 0)
  on conflict (character_id) do nothing;

  perform 1
    from public.alignments a
   where a.character_id in (v_attacker.id, v_target.id)
   order by a.character_id asc
     for update;

  select * into v_atk_align from public.alignments a where a.character_id = v_attacker.id;
  select * into v_tgt_align from public.alignments a where a.character_id = v_target.id;

  v_db_atk_zone := coalesce(nullif(btrim(v_attacker.zone_id), ''), nullif(btrim(v_attacker.last_map), ''), 'whisper_isle');
  v_db_tgt_zone := coalesce(nullif(btrim(v_target.zone_id), ''), nullif(btrim(v_target.last_map), ''), 'whisper_isle');

  if public.is_safe_zone_id(v_db_atk_zone)
     or public.is_safe_zone_id(v_db_tgt_zone)
     or (v_arg_atk_zone is not null and public.is_safe_zone_id(v_arg_atk_zone))
     or (v_arg_tgt_zone is not null and public.is_safe_zone_id(v_arg_tgt_zone)) then
    return jsonb_build_object(
      'ok', false,
      'killed', false,
      'code', 'SAFE_ZONE_PROTECTED',
      'reason', 'SAFE_ZONE_PROTECTED',
      'error', 'SAFE_ZONE_PROTECTED',
      'attacker_zone', coalesce(v_arg_atk_zone, v_db_atk_zone),
      'target_zone', v_db_tgt_zone
    );
  end if;

  v_eff_atk_zone := coalesce(v_arg_atk_zone, v_db_atk_zone);
  v_eff_tgt_zone := coalesce(v_arg_tgt_zone, v_db_tgt_zone);

  if lower(v_eff_atk_zone) <> lower(v_eff_tgt_zone) or lower(v_db_atk_zone) <> lower(v_db_tgt_zone) then
    return jsonb_build_object(
      'ok', false,
      'killed', false,
      'code', 'ZONE_MISMATCH',
      'reason', 'ZONE_MISMATCH',
      'error', 'ZONE_MISMATCH',
      'attacker_zone', v_db_atk_zone,
      'target_zone', v_db_tgt_zone
    );
  end if;

  if v_attacker.level <= 5 or v_target.level <= 5 then
    return jsonb_build_object(
      'ok', false,
      'killed', false,
      'code', 'PVP_BEGINNER_PROTECTED',
      'reason', 'PVP_BEGINNER_PROTECTED',
      'error', 'PVP_BEGINNER_PROTECTED',
      'attacker_level', v_attacker.level,
      'target_level', v_target.level
    );
  end if;

  select exists (
           select 1
             from public.party_members pm1
             join public.party_members pm2 on pm2.party_id = pm1.party_id
             join public.parties p on p.id = pm1.party_id
            where pm1.character_id = v_attacker.id
              and pm2.character_id = v_target.id
              and pm1.status = 'joined'
              and pm2.status = 'joined'
              and p.status = 'active'
         )
    into v_same_party;

  select gm.guild_id,
         (g.sanctuary_holder_until is not null and g.sanctuary_holder_until > v_now)
    into v_att_guild_id, v_att_is_holder
    from public.guild_members gm
    join public.guilds g on g.id = gm.guild_id
   where gm.character_id = v_attacker.id
     and gm.status = 'joined'
     and g.status = 'active'
   limit 1;

  select gm.guild_id,
         (g.sanctuary_holder_until is not null and g.sanctuary_holder_until > v_now)
    into v_tgt_guild_id, v_tgt_is_holder
    from public.guild_members gm
    join public.guilds g on g.id = gm.guild_id
   where gm.character_id = v_target.id
     and gm.status = 'joined'
     and g.status = 'active'
   limit 1;

  v_same_guild := (v_att_guild_id is not null and v_tgt_guild_id is not null and v_att_guild_id = v_tgt_guild_id);

  if v_same_party or v_same_guild then
    return jsonb_build_object(
      'ok', false,
      'killed', false,
      'code', 'FRIENDLY_FIRE_BLOCKED',
      'reason', 'FRIENDLY_FIRE_BLOCKED',
      'error', 'FRIENDLY_FIRE_BLOCKED',
      'same_party', v_same_party,
      'same_guild', v_same_guild
    );
  end if;

  if v_target.hp <= 0 then
    return jsonb_build_object(
      'ok', false,
      'killed', false,
      'code', 'TARGET_ALREADY_DEAD',
      'reason', 'TARGET_ALREADY_DEAD',
      'error', 'TARGET_ALREADY_DEAD'
    );
  end if;

  if v_attacker.hp <= 0 then
    return jsonb_build_object(
      'ok', false,
      'killed', false,
      'code', 'ATTACKER_DEAD',
      'reason', 'ATTACKER_DEAD',
      'error', 'ATTACKER_DEAD'
    );
  end if;

  select * into v_war from public.get_sanctuary_war_state(v_now);
  v_is_official_sanctuary_war := (
    lower(v_db_tgt_zone) = 'sanctuary_citadel'
    and coalesce(v_war.is_war_active, false)
    and v_att_guild_id is not null
    and v_tgt_guild_id is not null
    and v_att_guild_id <> v_tgt_guild_id
  );

  select * into v_atk_stats from public.calc_character_combat_stats(v_attacker.id);
  select * into v_tgt_stats from public.calc_character_combat_stats(v_target.id);
  v_tgt_max_hp := greatest(1, coalesce(v_tgt_stats.max_hp, 240));
  if coalesce(v_tgt_is_holder, false) then
    v_tgt_max_hp := greatest(1, floor(v_tgt_max_hp::numeric * 1.03)::int);
  end if;

  v_attacker_prev_score := least(1000, greatest(0, coalesce(v_atk_align.alignment_score, v_atk_align.value, 500)));
  v_attacker_prev_grade := public.get_alignment_grade5(v_attacker_prev_score);
  v_victim_score := least(1000, greatest(0, coalesce(v_tgt_align.alignment_score, v_tgt_align.value, 500)));
  v_victim_tier := public.get_alignment_tier(v_victim_score);
  v_victim_grade := public.get_alignment_grade5(v_victim_score);

  if v_attacker_prev_grade = 'deep_chaos' then
    v_pvp_dmg_bps := 11000;
  elsif v_attacker_prev_grade = 'chaos' then
    v_pvp_dmg_bps := 10600;
  else
    v_pvp_dmg_bps := 10000;
  end if;

  if v_tgt_stats.def >= 0 then
    v_mitigation := 65.0 / (65.0 + v_tgt_stats.def::numeric);
  else
    v_mitigation := 2.0 - (65.0 / (65.0 - v_tgt_stats.def::numeric));
  end if;

  v_damage := greatest(
    1,
    floor(
      greatest(0, v_atk_stats.atk)::numeric
      * v_mitigation
      * 0.70
      * (v_pvp_dmg_bps::numeric / 10000.0)
      + 0.5
    )::int
  );

  v_before_hp := least(v_tgt_max_hp, greatest(1, v_target.hp));
  v_remain_hp := greatest(0, v_before_hp - v_damage);

  if v_remain_hp > 0 then
    update public.characters
       set hp = v_remain_hp,
           max_hp = v_tgt_max_hp,
           client_prefs = jsonb_set(coalesce(client_prefs, '{}'::jsonb), '{hp}', to_jsonb(v_remain_hp), true),
           updated_at = v_now
     where id = v_target.id;

    update public.alignments
       set last_pvp_at = v_now,
           updated_at = v_now
     where character_id in (v_attacker.id, v_target.id);

    return jsonb_build_object(
      'ok', true,
      'killed', false,
      'is_sanctuary_war_pvp', v_is_official_sanctuary_war,
      'attacker_id', v_attacker.id,
      'target_id', v_target.id,
      'zone', v_db_tgt_zone,
      'damage', v_damage,
      'pvp_damage_bps', v_pvp_dmg_bps,
      'attacker_atk', v_atk_stats.atk,
      'target_def', v_tgt_stats.def,
      'target_hp_before', v_before_hp,
      'target_hp_after', v_remain_hp,
      'target_max_hp', v_tgt_max_hp,
      'attacker_alignment', v_attacker_prev_score,
      'attacker_tier', public.get_alignment_tier(v_attacker_prev_score),
      'attacker_grade', v_attacker_prev_grade,
      'target_alignment', v_victim_score,
      'target_tier', v_victim_tier,
      'target_grade', v_victim_grade,
      'loot', null
    );
  end if;

  select exists (
    select 1
      from public.audit_log al
     where al.rpc_name = 'api_pvp_attack'
       and al.ok = true
       and al.actor_character_id = v_attacker.id
       and al.created_at >= (v_now - interval '10 minutes')
       and coalesce(al.payload ->> 'killed', 'false') = 'true'
       and coalesce(al.payload ->> 'target_character_id', '') = v_target.id::text
  ) into v_repeat_kill;

  if v_is_official_sanctuary_war then
    v_raw_delta := 0;
    v_is_pk := false;
    v_is_just_execution := false;
  elsif v_victim_grade = 'deep_order' then
    v_raw_delta := -320;
    v_is_pk := true;
    v_is_just_execution := false;
  elsif v_victim_grade = 'order' then
    v_raw_delta := -300;
    v_is_pk := true;
    v_is_just_execution := false;
  elsif v_victim_grade = 'neutral' then
    v_raw_delta := -250;
    v_is_pk := true;
    v_is_just_execution := false;
  elsif v_victim_grade = 'deep_chaos' then
    v_is_pk := false;
    v_is_just_execution := true;
    v_raw_delta := case when v_repeat_kill then 0 else 65 end;
  else
    v_is_pk := false;
    v_is_just_execution := true;
    v_raw_delta := case when v_repeat_kill then 0 else 50 end;
  end if;

  v_killer_new_score := least(1000, greatest(0, v_attacker_prev_score + v_raw_delta));
  v_killer_new_tier := public.get_alignment_tier(v_killer_new_score);
  v_killer_new_grade := public.get_alignment_grade5(v_killer_new_score);
  v_new_pk_count := coalesce(v_atk_align.pk_count, 0) + (case when v_is_pk then 1 else 0 end);
  v_new_lawful_kills := coalesce(v_atk_align.lawful_kills, 0)
    + (case when v_is_just_execution and not v_repeat_kill then 1 else 0 end);

  update public.alignments
     set alignment_score = v_killer_new_score,
         value = v_killer_new_score,
         pk_count = v_new_pk_count,
         lawful_kills = v_new_lawful_kills,
         last_pvp_at = v_now,
         updated_at = v_now
   where character_id = v_attacker.id;

  update public.alignments
     set last_pvp_at = v_now,
         updated_at = v_now
   where character_id = v_target.id;

  if v_target.level >= 60 then
    v_new_target_exp := 0;
    v_exp_lost := 0;
  elsif v_target.level <= 10 or v_target.exp <= 0 then
    v_new_target_exp := greatest(0::bigint, v_target.exp);
    v_exp_lost := 0;
  else
    v_exp_needed := public.calc_level_exp_needed(v_target.level::int);
    v_exp_loss_bps := case v_victim_grade
      when 'deep_order' then 200
      when 'order'      then 350
      when 'neutral'    then 500
      when 'chaos'      then 650
      else                   800
    end;
    v_raw_exp_loss := (v_exp_needed * v_exp_loss_bps::bigint) / 10000::bigint;
    v_exp_lost := least(greatest(0::bigint, v_target.exp), greatest(0::bigint, v_raw_exp_loss));
    v_new_target_exp := greatest(0::bigint, v_target.exp - v_exp_lost);
  end if;

  v_new_target_cur := v_target.cur;
  v_new_attacker_cur := v_attacker.cur;

  if v_is_official_sanctuary_war then
    v_bounty_block_reason := 'SANCTUARY_WAR_IMMUNITY';
  elsif not v_is_just_execution then
    v_bounty_block_reason := 'NOT_CHAOS_TARGET';
  elsif v_repeat_kill then
    v_bounty_block_reason := 'REPEAT_KILL_COOLDOWN';
  elsif v_target.level <= 10 then
    v_bounty_block_reason := 'NEWBIE_PROTECTED';
  elsif v_target.cur <= 0 then
    v_bounty_block_reason := 'ZERO_VICTIM_CUR';
  else
    if v_victim_grade = 'deep_chaos' then
      v_bounty_bps := 500;
      v_bounty_cap := 6000;
    else
      v_bounty_bps := 300;
      v_bounty_cap := 3000;
    end if;

    v_bounty_collected := least(
      v_target.cur,
      v_bounty_cap,
      greatest(0::bigint, (v_target.cur * v_bounty_bps::bigint) / 10000::bigint)
    );

    if v_bounty_collected > 0 then
      v_bounty_payout := (v_bounty_collected * 8000::bigint) / 10000::bigint;
      v_bounty_tax_burned := v_bounty_collected - v_bounty_payout;
      v_new_target_cur := v_target.cur - v_bounty_collected;
      v_new_attacker_cur := v_attacker.cur + v_bounty_payout;

      if v_bounty_payout > 0 then
        update public.characters
           set cur = v_new_attacker_cur,
               updated_at = v_now
         where id = v_attacker.id;
      end if;

      v_loot := jsonb_build_object(
        'dropped', true,
        'kind', 'bounty',
        'cur_amount', v_bounty_payout,
        'collected_cur', v_bounty_collected,
        'tax_burned', v_bounty_tax_burned
      );
    else
      v_bounty_block_reason := 'BELOW_MIN_COLLECTABLE';
    end if;
  end if;

  if v_is_official_sanctuary_war then
    v_shackle_sec := 0;
  else
    v_shackle_sec := case
      when v_victim_grade = 'deep_chaos' then 25
      when v_victim_grade = 'chaos'      then 15
      else 0
    end;
  end if;

  v_respawn_hp := greatest(1, floor(v_tgt_max_hp::numeric * 0.65)::int);
  v_target_prefs := jsonb_set(
    jsonb_set(
      jsonb_set(coalesce(v_target.client_prefs, '{}'::jsonb), '{hp}', to_jsonb(v_respawn_hp), true),
      '{x}',
      to_jsonb(13.0),
      true
    ),
    '{y}',
    to_jsonb(14.8),
    true
  );

  if v_shackle_sec > 0 then
    v_shackle_until_ms := (floor(extract(epoch from v_now) * 1000)::bigint) + (v_shackle_sec::bigint * 1000::bigint);
    v_target_prefs := jsonb_set(v_target_prefs, '{sanctuaryShackleUntilMs}', to_jsonb(v_shackle_until_ms), true);
  end if;

  update public.characters
     set hp = v_respawn_hp,
         max_hp = v_tgt_max_hp,
         exp = v_new_target_exp,
         cur = v_new_target_cur,
         zone_id = 'whisper_isle',
         last_map = 'whisper_isle',
         last_x = 13,
         last_y = 15,
         client_prefs = v_target_prefs,
         updated_at = v_now
   where id = v_target.id;

  insert into public.audit_log (rpc_name, actor_character_id, payload, ok)
  values (
    'api_pvp_attack',
    v_attacker.id,
    jsonb_build_object(
      'target_character_id', v_target.id,
      'zone', v_db_tgt_zone,
      'respawn_zone', 'whisper_isle',
      'damage', v_damage,
      'pvp_damage_bps', v_pvp_dmg_bps,
      'killed', true,
      'is_sanctuary_war_pvp', v_is_official_sanctuary_war,
      'is_just_execution', v_is_just_execution,
      'repeat_kill_blocked', v_repeat_kill,
      'killer_alignment_before', v_attacker_prev_score,
      'killer_alignment_after', v_killer_new_score,
      'killer_tier_after', v_killer_new_tier,
      'killer_grade_after', v_killer_new_grade,
      'pk_count', v_new_pk_count,
      'lawful_kills', v_new_lawful_kills,
      'victim_alignment', v_victim_score,
      'victim_tier', v_victim_tier,
      'victim_grade', v_victim_grade,
      'victim_exp_lost', v_exp_lost,
      'bounty_collected', v_bounty_collected,
      'bounty_payout', v_bounty_payout,
      'bounty_tax_burned', v_bounty_tax_burned,
      'bounty_block_reason', v_bounty_block_reason,
      'sanctuary_shackle_sec', v_shackle_sec,
      'loot', v_loot
    ),
    true
  );

  return jsonb_build_object(
    'ok', true,
    'killed', true,
    'is_sanctuary_war_pvp', v_is_official_sanctuary_war,
    'is_just_execution', v_is_just_execution,
    'repeat_kill_blocked', v_repeat_kill,
    'attacker_id', v_attacker.id,
    'target_id', v_target.id,
    'zone', v_db_tgt_zone,
    'respawn_zone', 'whisper_isle',
    'damage', v_damage,
    'pvp_damage_bps', v_pvp_dmg_bps,
    'attacker_atk', v_atk_stats.atk,
    'target_def', v_tgt_stats.def,
    'target_hp_before', v_before_hp,
    'target_hp_after', 0,
    'target_respawn_hp', v_respawn_hp,
    'target_max_hp', v_tgt_max_hp,
    'target_exp_lost', v_exp_lost,
    'target_exp_after', v_new_target_exp,
    'attacker_alignment_before', v_attacker_prev_score,
    'attacker_alignment', v_killer_new_score,
    'attacker_alignment_delta', v_killer_new_score - v_attacker_prev_score,
    'attacker_tier', v_killer_new_tier,
    'attacker_grade', v_killer_new_grade,
    'pk_count', v_new_pk_count,
    'lawful_kills', v_new_lawful_kills,
    'target_alignment', v_victim_score,
    'target_tier', v_victim_tier,
    'target_grade', v_victim_grade,
    'bounty_collected', v_bounty_collected,
    'bounty_payout', v_bounty_payout,
    'bounty_tax_burned', v_bounty_tax_burned,
    'bounty_block_reason', v_bounty_block_reason,
    'sanctuary_shackle_sec', v_shackle_sec,
    'loot', v_loot
  );
end;
$$;

-- ----------------------------------------------------------------------------
-- 6) api_gm_action: 서버 권위(SECURITY DEFINER) 운영자 전용 테스트 콘솔 통합 RPC
--    - 세션 토큰 검증 + characters FOR UPDATE 행 잠금 + c.is_gm = true 재검증
--    - 지급되는 모든 아이템은 무조건 bound = true 귀속 강제 및 audit_log 기록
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

  v_col_elem text;
  v_col_arr jsonb := '[]'::jsonb;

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

  -- [A] 레벨 즉시 설정 (Lv.1 ~ 60)
  if v_action = 'set_level' then
    v_target_lv := greatest(1, least(60, coalesce((v_args->>'level')::int, v_char.level)));
    update public.characters
       set level = v_target_lv::smallint,
           exp = 0,
           stat_points = greatest(0, (v_target_lv - 1) * 3)::smallint,
           updated_at = v_now
     where id = v_char.id;
    v_summary := '레벨을 Lv.' || v_target_lv::text || ' 로 설정했습니다.';

  -- [B] 직업 즉시 전환 (knight / elf / wizard / dark)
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

  -- [C] 뎅(화폐) 즉시 지급 / 지정 / 초기화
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

  -- [D] 성향치(0 ~ 1000) 즉시 변경 및 성소 속박 해제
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

  -- [E] 비전 각인서 4종(궁극기) · 동행 4종 (및 선택 시 장비 수집 도감) 일괄 해금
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

  -- [F] 장비 수집 도감 초기화 (도감 등록 테스트용)
  elsif v_action = 'reset_collection' then
    update public.characters
       set equip_collection = '[]'::jsonb,
           updated_at = v_now
     where id = v_char.id;
    v_summary := '장비 수집 도감을 초기화했습니다.';

  -- [G] 1·2단 가속 및 6단계 전술 형상 즉시 적용 / 해제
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
        'form_valtra_archon'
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

  -- [H] 전체 103종 아이템 검색·강화(+0~+30)·미감정/감정 접두(8종 × 1~5단계) 지정 지급 (항상 bound = true)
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
         and coalesce(ci.bag_slot, 0) < 100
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
          from generate_series(50, 99) as gs(slot_no)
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

  -- [I] 강화·감정·제작·전투 테스트용 주문서/재료 올인원 보급 키트 (전량 bound = true)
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
         and coalesce(ci.bag_slot, 0) < 100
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

  -- [J] 가방 미장착 아이템 일괄 비우기 (잠금 장비 기본 보호)
  elsif v_action = 'clear_bag' then
    v_include_locked := coalesce((v_args->>'include_locked')::boolean, false);
    delete from public.character_items ci
     where ci.character_id = v_char.id
       and ci.equipped = false
       and coalesce(ci.bag_slot, 0) < 100
       and (v_include_locked or coalesce(ci.locked, false) = false);
    get diagnostics v_deleted_cnt = row_count;
    v_summary := '가방 미장착 아이템 ' || v_deleted_cnt::text || '건을 비웠습니다.';

  -- [K] 12개 정규 맵 즉시 텔레포트 좌표 동기화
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

  -- [L] 증명의 탑 단계 점프(0~20단계) 및 초기화
  elsif v_action = 'set_proof_tower' then
    v_pt_reset := coalesce((v_args->>'reset')::boolean, false);
    if v_pt_reset then
      v_pt_json := '{}'::jsonb;
      v_summary := '증명의 탑 진행 기록을 초기화했습니다.';
    else
      v_pt_stage := greatest(0, least(20, coalesce((v_args->>'highest_stage')::int, 0)));
      v_pt_json := jsonb_build_object(
        'highest_stage', v_pt_stage,
        'best_highest_ms', case when v_pt_stage > 0 then 30000 else null end,
        'total_clears', greatest(v_pt_stage, coalesce((v_char.proof_tower->>'total_clears')::int, 0)),
        'claimed_week_cycle', v_char.proof_tower->>'claimed_week_cycle'
      );
      v_summary := '증명의 탑 최고 돌파 단계를 ' || v_pt_stage::text || '단계로 설정했습니다.';
    end if;
    update public.characters
       set proof_tower = v_pt_json,
           updated_at = v_now
     where id = v_char.id;

  -- [M] 전역 공지 배너 즉시 발송 (속도 제한 면제)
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

  -- 변경 후 서버 권위 전투력·최대 HP 재계산 및 체력 완전 회복 반영
  select * into v_char from public.characters c where c.id = v_char_id;
  select * into v_st from public.calc_character_combat_stats(v_char.id);
  v_new_max_hp := greatest(1, coalesce(v_st.max_hp, 240));

  select coalesce(sum(ci.enhance), 0)::int
    into v_enhance_sum
    from public.character_items ci
   where ci.character_id = v_char.id
     and ci.equipped = true;

  v_new_power := (v_char.level::int * 120) + (v_enhance_sum * 45);
  v_prefs := jsonb_set(coalesce(v_char.client_prefs, '{}'::jsonb), '{hp}', to_jsonb(v_new_max_hp), true);

  update public.characters
     set max_hp = v_new_max_hp,
         hp = case
           when v_action in ('set_level', 'set_class') then v_new_max_hp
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
-- 7) api_health: Phase C30 스키마 버전 및 운영자 콘솔·경제 격리 메타데이터 노출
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
    'schema_version', '20270102004500_phase_c30_gm_operator_console_and_isolation',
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
    'max_save_items', 220,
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
    'party_exp_bonus_pct', jsonb_build_object('1', 100, '2', 130, '3', 155, '4', 180),
    'gm_console_enabled', true,
    'gm_strict_economy_isolation', true
  );
end;
$$;

-- ----------------------------------------------------------------------------
-- 8) 실행 권한 명시적 회수·부여 및 PostgREST 스키마 캐시 리로드
-- ----------------------------------------------------------------------------
revoke all on function public.is_gm_character_id(uuid) from public, anon, authenticated;
revoke all on function public.gm_resolve_item_slot(text) from public, anon, authenticated;
revoke all on function public.trg_fn_gm_force_bound_character_items() from public, anon, authenticated;
revoke all on function public.trg_fn_gm_block_trades() from public, anon, authenticated;
revoke all on function public.trg_fn_gm_block_trade_items() from public, anon, authenticated;
revoke all on function public.trg_fn_gm_block_mails() from public, anon, authenticated;
revoke all on function public.trg_fn_gm_block_guilds() from public, anon, authenticated;
revoke all on function public.trg_fn_gm_block_guild_members() from public, anon, authenticated;
revoke all on function public.trg_fn_gm_block_guild_warehouse_items() from public, anon, authenticated;
revoke all on function public.trg_fn_gm_block_parties() from public, anon, authenticated;
revoke all on function public.trg_fn_gm_block_party_members() from public, anon, authenticated;

revoke all on function public.api_get_character(text) from public;
revoke all on function public.api_save_progress(text, jsonb) from public;
revoke all on function public.api_ranking_top(text, text, int) from public;
revoke all on function public.api_proof_tower_rankings(text, integer) from public;
revoke all on function public.api_pvp_attack(text, uuid, text, text) from public;
revoke all on function public.api_gm_action(text, text, jsonb) from public;
revoke all on function public.api_health() from public;

grant execute on function public.api_get_character(text) to anon, authenticated;
grant execute on function public.api_save_progress(text, jsonb) to anon, authenticated;
grant execute on function public.api_ranking_top(text, text, int) to anon, authenticated;
grant execute on function public.api_proof_tower_rankings(text, integer) to anon, authenticated;
grant execute on function public.api_pvp_attack(text, uuid, text, text) to anon, authenticated;
grant execute on function public.api_gm_action(text, text, jsonb) to anon, authenticated;
grant execute on function public.api_health() to anon, authenticated;

notify pgrst, 'reload schema';
