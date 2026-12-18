-- ============================================================================
-- 0011_alignment_and_pvp_rpcs.sql
-- 발트라 연대기 Stage 4 (P4-5): 성향치(0~1000) 3구간 및 서버 권위 행 잠금 PvP·카오틱 드롭 RPC
-- - 락 계층 고정: public.characters(id ASC) -> public.alignments(character_id ASC)
--                -> public.character_items(id ASC)
-- - 마을 안전지대(속삭임 섬 등) 공격 원천 차단(카오틱 공격자 포함), 초보자(Lv<=5) 보호,
--   동일 파티/결의단 아군 오사 차단(FRIENDLY_FIRE_BLOCKED)
-- - 카오틱(0~299) 사망 시 미장착 아이템 최대 1슬롯(또는 보유 크로니아 10%) 원자적 이전 및
--   같은 트랜잭션 내 즉시 마을 귀환 처리로 동시 치명타(Promise.all) 이중 처치·이중 드롭 원천 차단
-- - 모든 SECURITY DEFINER 함수에 SET search_path = public 명시
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1) 성향치(alignments) 및 캐릭터(characters) 전투·구역 보조 컬럼 멱등 보강 + RLS 잠금
-- ----------------------------------------------------------------------------

-- 1-A. alignments: alignment_score(0..1000), pk_count, lawful_kills, last_pvp_at, updated_at
alter table public.alignments
  add column if not exists alignment_score integer not null default 500,
  add column if not exists pk_count integer not null default 0,
  add column if not exists lawful_kills integer not null default 0,
  add column if not exists last_pvp_at timestamptz,
  add column if not exists updated_at timestamptz not null default now();

update public.alignments
   set alignment_score = least(1000, greatest(0, coalesce(alignment_score, value, 500))),
       value = least(1000, greatest(0, coalesce(alignment_score, value, 500))),
       pk_count = greatest(0, coalesce(pk_count, 0)),
       lawful_kills = greatest(0, coalesce(lawful_kills, 0))
 where alignment_score is distinct from least(1000, greatest(0, coalesce(alignment_score, value, 500)))
    or value is distinct from least(1000, greatest(0, coalesce(alignment_score, value, 500)))
    or pk_count < 0
    or lawful_kills < 0;

alter table public.alignments
  drop constraint if exists alignments_value_check;

alter table public.alignments
  add constraint alignments_value_check
  check (value between 0 and 1000);

alter table public.alignments
  drop constraint if exists alignments_score_check;

alter table public.alignments
  add constraint alignments_score_check
  check (alignment_score between 0 and 1000);

alter table public.alignments
  drop constraint if exists alignments_pk_count_check;

alter table public.alignments
  add constraint alignments_pk_count_check
  check (pk_count >= 0);

alter table public.alignments
  drop constraint if exists alignments_lawful_kills_check;

alter table public.alignments
  add constraint alignments_lawful_kills_check
  check (lawful_kills >= 0);

create or replace function public.trg_sync_alignments_score()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if tg_op = 'INSERT' then
    if new.alignment_score is not null and new.alignment_score <> 500 and (new.value is null or new.value = 500) then
      new.value := new.alignment_score;
    elsif new.value is not null and new.value <> 500 and (new.alignment_score is null or new.alignment_score = 500) then
      new.alignment_score := new.value;
    else
      new.value := coalesce(new.alignment_score, new.value, 500);
      new.alignment_score := new.value;
    end if;
  else
    if new.alignment_score is distinct from old.alignment_score and new.value is not distinct from old.value then
      new.value := new.alignment_score;
    elsif new.value is distinct from old.value and new.alignment_score is not distinct from old.alignment_score then
      new.alignment_score := new.value;
    else
      new.value := coalesce(new.alignment_score, new.value, 500);
    end if;
  end if;

  new.value := least(1000, greatest(0, coalesce(new.value, 500)));
  new.alignment_score := new.value;
  new.pk_count := greatest(0, coalesce(new.pk_count, 0));
  new.lawful_kills := greatest(0, coalesce(new.lawful_kills, 0));
  new.updated_at := coalesce(new.updated_at, now());
  return new;
end;
$$;

revoke all on function public.trg_sync_alignments_score() from public, anon, authenticated;

drop trigger if exists trg_alignments_sync_score on public.alignments;
create trigger trg_alignments_sync_score
  before insert or update on public.alignments
  for each row
  execute function public.trg_sync_alignments_score();

-- 기존 캐릭터 중 alignments 누락 행 기본값 500 보충
insert into public.alignments (character_id, value, alignment_score, pk_count, lawful_kills)
select c.id, 500, 500, 0, 0
  from public.characters c
 where not exists (
         select 1
           from public.alignments a
          where a.character_id = c.id
       )
on conflict (character_id) do nothing;

-- 1-B. characters: zone_id, hp, max_hp 보조 컬럼 멱등 보강
alter table public.characters
  add column if not exists zone_id text not null default 'whisper_isle',
  add column if not exists hp integer not null default 240,
  add column if not exists max_hp integer not null default 240;

alter table public.characters
  drop constraint if exists characters_hp_non_negative_check;

alter table public.characters
  add constraint characters_hp_non_negative_check
  check (hp >= 0);

alter table public.characters
  drop constraint if exists characters_max_hp_positive_check;

alter table public.characters
  add constraint characters_max_hp_positive_check
  check (max_hp >= 1);

alter table public.characters
  drop constraint if exists characters_zone_id_len_check;

alter table public.characters
  add constraint characters_zone_id_len_check
  check (char_length(btrim(zone_id)) between 1 and 32);

create index if not exists idx_characters_room_zone
  on public.characters (room_code, zone_id)
  where deleted_at is null;

-- 1-C. alignments 및 characters 직접 접근 원천 차단·RLS 활성화 유지 (클라이언트 쓰기 정책 0건)
revoke all on table
  public.alignments,
  public.characters,
  public.character_items,
  public.audit_log
from public, anon, authenticated;

alter table public.alignments enable row level security;
alter table public.characters enable row level security;
alter table public.character_items enable row level security;
alter table public.audit_log enable row level security;

-- ----------------------------------------------------------------------------
-- 2) 내부 성향·안전지대·전투 스탯 계산 보조 함수 (클라이언트 직접 호출 비공개)
-- ----------------------------------------------------------------------------

-- 2-A. 성향 구간 판정 ('chaotic': 0..299, 'neutral': 300..699, 'lawful': 700..1000)
create or replace function public.get_alignment_tier(p_score integer)
returns text
language sql
immutable
set search_path = public
as $$
  select case
    when least(1000, greatest(0, coalesce(p_score, 500))) <= 299 then 'chaotic'
    when least(1000, greatest(0, coalesce(p_score, 500))) >= 700 then 'lawful'
    else 'neutral'
  end;
$$;

revoke all on function public.get_alignment_tier(integer) from public, anon, authenticated;

-- 2-B. 마을/안전지대 식별자 판정
create or replace function public.is_safe_zone_id(p_zone text)
returns boolean
language sql
immutable
set search_path = public
as $$
  select lower(btrim(coalesce(p_zone, ''))) in (
    'whisper_isle',
    'village',
    'town',
    'safe',
    'safe_zone',
    'sanctuary'
  );
$$;

revoke all on function public.is_safe_zone_id(text) from public, anon, authenticated;

-- 2-C. 서버 권위 캐릭터 전투 스탯(atk, def, max_hp) 산출 (classes.json + items.json + rules.js 일치)
create or replace function public.calc_character_combat_stats(p_character_id uuid)
returns table (
  atk integer,
  def integer,
  max_hp integer
)
language plpgsql
stable
set search_path = public
as $$
declare
  v_class text := 'knight';
  v_lv integer := 1;
  v_atk integer := 18;
  v_def integer := 7;
  v_max_hp integer := 240;
  v_eq record;
  v_tpl_atk integer;
  v_tpl_def integer;
  v_tpl_hp integer;
  v_is_weapon boolean;
  v_enh integer;
begin
  select c.class_id, greatest(1, least(40, coalesce(c.level::int, 1)))
    into v_class, v_lv
    from public.characters c
   where c.id = p_character_id
   limit 1;

  if not found then
    return query select 18, 7, 240;
    return;
  end if;

  if v_class = 'elf' then
    v_max_hp := floor(178.0 + (v_lv - 1)::numeric * 20.0)::int;
    v_atk    := floor(15.0  + (v_lv - 1)::numeric * 2.8)::int;
    v_def    := floor(4.0   + (v_lv - 1)::numeric * 0.8)::int;
  elsif v_class = 'wizard' then
    v_max_hp := floor(156.0 + (v_lv - 1)::numeric * 16.0)::int;
    v_atk    := floor(20.0  + (v_lv - 1)::numeric * 3.5)::int;
    v_def    := floor(3.0   + (v_lv - 1)::numeric * 0.65)::int;
  elsif v_class = 'dark' then
    v_max_hp := floor(194.0 + (v_lv - 1)::numeric * 23.0)::int;
    v_atk    := floor(16.0  + (v_lv - 1)::numeric * 3.1)::int;
    v_def    := floor(5.0   + (v_lv - 1)::numeric * 0.85)::int;
  else
    v_max_hp := floor(240.0 + (v_lv - 1)::numeric * 30.0)::int;
    v_atk    := floor(18.0  + (v_lv - 1)::numeric * 3.2)::int;
    v_def    := floor(7.0   + (v_lv - 1)::numeric * 1.1)::int;
  end if;

  for v_eq in
    select ci.item_id, ci.equip_slot, greatest(0, least(15, coalesce(ci.enhance::int, 0))) as enh
      from public.character_items ci
     where ci.character_id = p_character_id
       and ci.equipped = true
  loop
    v_tpl_atk := 0;
    v_tpl_def := 0;
    v_tpl_hp := 0;
    v_is_weapon := (coalesce(v_eq.equip_slot, '') = 'weapon');

    case v_eq.item_id
      -- 무기 17종
      when 'wp_knight_1'    then v_tpl_atk := 20; v_tpl_def := 1;  v_tpl_hp := 30;  v_is_weapon := true;
      when 'wp_elf_1'       then v_tpl_atk := 15; v_tpl_def := 0;  v_tpl_hp := 0;   v_is_weapon := true;
      when 'wp_wiz_1'       then v_tpl_atk := 19; v_tpl_def := 0;  v_tpl_hp := 0;   v_is_weapon := true;
      when 'wp_dark_1'      then v_tpl_atk := 8;  v_tpl_def := 0;  v_tpl_hp := 0;   v_is_weapon := true;
      when 'wp_knight_2'    then v_tpl_atk := 39; v_tpl_def := 2;  v_tpl_hp := 70;  v_is_weapon := true;
      when 'wp_elf_2'       then v_tpl_atk := 30; v_tpl_def := 0;  v_tpl_hp := 0;   v_is_weapon := true;
      when 'wp_wiz_2'       then v_tpl_atk := 37; v_tpl_def := 1;  v_tpl_hp := 0;   v_is_weapon := true;
      when 'wp_dark_2'      then v_tpl_atk := 18; v_tpl_def := 0;  v_tpl_hp := 0;   v_is_weapon := true;
      when 'sword_oath'     then v_tpl_atk := 73; v_tpl_def := 4;  v_tpl_hp := 130; v_is_weapon := true;
      when 'wp_elf_3'       then v_tpl_atk := 57; v_tpl_def := 2;  v_tpl_hp := 0;   v_is_weapon := true;
      when 'wp_wiz_3'       then v_tpl_atk := 68; v_tpl_def := 2;  v_tpl_hp := 0;   v_is_weapon := true;
      when 'dual_obsidian'  then v_tpl_atk := 36; v_tpl_def := 1;  v_tpl_hp := 0;   v_is_weapon := true;
      when 'sword_judgment' then v_tpl_atk := 96; v_tpl_def := 6;  v_tpl_hp := 195; v_is_weapon := true;
      when 'sword_hellfire' then v_tpl_atk := 85; v_tpl_def := 4;  v_tpl_hp := 145; v_is_weapon := true;
      when 'bow_abyss'      then v_tpl_atk := 80; v_tpl_def := 3;  v_tpl_hp := 120; v_is_weapon := true;
      when 'staff_ember'    then v_tpl_atk := 92; v_tpl_def := 4;  v_tpl_hp := 110; v_is_weapon := true;
      when 'dual_thunder'   then v_tpl_atk := 58; v_tpl_def := 3;  v_tpl_hp := 125; v_is_weapon := true;
      -- 투구 6종
      when 'ar_helm_1'      then v_tpl_atk := 0;  v_tpl_def := 3;  v_tpl_hp := 18;  v_is_weapon := false;
      when 'ar_elfcap_1'    then v_tpl_atk := 0;  v_tpl_def := 2;  v_tpl_hp := 12;  v_is_weapon := false;
      when 'ar_hood_1'      then v_tpl_atk := 1;  v_tpl_def := 2;  v_tpl_hp := 0;   v_is_weapon := false;
      when 'ar_mask_1'      then v_tpl_atk := 1;  v_tpl_def := 2;  v_tpl_hp := 0;   v_is_weapon := false;
      when 'helm_warden'    then v_tpl_atk := 2;  v_tpl_def := 8;  v_tpl_hp := 55;  v_is_weapon := false;
      when 'helm_tomblord'  then v_tpl_atk := 8;  v_tpl_def := 19; v_tpl_hp := 160; v_is_weapon := false;
      -- 갑옷 7종
      when 'ar_chain_1'     then v_tpl_atk := 0;  v_tpl_def := 6;  v_tpl_hp := 35;  v_is_weapon := false;
      when 'ar_tunic_1'     then v_tpl_atk := 0;  v_tpl_def := 4;  v_tpl_hp := 24;  v_is_weapon := false;
      when 'ar_robe_1'      then v_tpl_atk := 1;  v_tpl_def := 3;  v_tpl_hp := 0;   v_is_weapon := false;
      when 'ar_leather_1'   then v_tpl_atk := 1;  v_tpl_def := 4;  v_tpl_hp := 25;  v_is_weapon := false;
      when 'armor_warden'   then v_tpl_atk := 2;  v_tpl_def := 14; v_tpl_hp := 90;  v_is_weapon := false;
      when 'ar_armor_hero'  then v_tpl_atk := 5;  v_tpl_def := 25; v_tpl_hp := 170; v_is_weapon := false;
      when 'armor_goldplate' then v_tpl_atk := 9; v_tpl_def := 38; v_tpl_hp := 290; v_is_weapon := false;
      -- 보조 장비 6종
      when 'ar_shield_1'    then v_tpl_atk := 0;  v_tpl_def := 5;  v_tpl_hp := 30;  v_is_weapon := false;
      when 'ar_cloak_1'     then v_tpl_atk := 0;  v_tpl_def := 3;  v_tpl_hp := 22;  v_is_weapon := false;
      when 'ar_mcloak_1'    then v_tpl_atk := 1;  v_tpl_def := 3;  v_tpl_hp := 0;   v_is_weapon := false;
      when 'ar_boots_1'     then v_tpl_atk := 1;  v_tpl_def := 3;  v_tpl_hp := 0;   v_is_weapon := false;
      when 'cloak_ward'     then v_tpl_atk := 2;  v_tpl_def := 10; v_tpl_hp := 70;  v_is_weapon := false;
      when 'ar_sub_hero'    then v_tpl_atk := 5;  v_tpl_def := 20; v_tpl_hp := 135; v_is_weapon := false;
      else
        if v_is_weapon then
          v_tpl_atk := 15;
        else
          v_tpl_def := 4;
          v_tpl_hp := 20;
        end if;
    end case;

    v_enh := v_eq.enh;
    v_atk := v_atk + v_tpl_atk;
    v_def := v_def + v_tpl_def;
    v_max_hp := v_max_hp + v_tpl_hp;

    if v_is_weapon then
      v_atk := v_atk + (v_enh * 3) + (case when v_enh >= 7 then (v_enh - 6) * 4 else 0 end);
      v_max_hp := v_max_hp + (case when v_enh >= 7 then (v_enh - 6) * 20 else 0 end);
    else
      v_def := v_def + (v_enh * 2) + (case when v_enh >= 5 then (v_enh - 4) * 2 else 0 end);
      v_max_hp := v_max_hp + (v_enh * 14);
    end if;
  end loop;

  return query select greatest(1, v_atk), greatest(0, v_def), greatest(1, v_max_hp);
end;
$$;

revoke all on function public.calc_character_combat_stats(uuid) from public, anon, authenticated;

-- 기존 캐릭터 zone_id / max_hp / hp 정합성 동기화
do $$
declare
  v_row record;
  v_st record;
  v_zone text;
  v_pref_hp integer;
begin
  for v_row in
    select c.id, c.last_map, c.client_prefs
      from public.characters c
  loop
    select * into v_st from public.calc_character_combat_stats(v_row.id);
    v_zone := case
      when btrim(coalesce(v_row.last_map, '')) in ('', 'village') then 'whisper_isle'
      else left(btrim(v_row.last_map), 32)
    end;

    v_pref_hp := null;
    if v_row.client_prefs is not null and jsonb_typeof(v_row.client_prefs->'hp') = 'number' then
      v_pref_hp := round((v_row.client_prefs->>'hp')::numeric)::int;
    end if;

    update public.characters
       set zone_id = v_zone,
           max_hp = greatest(1, coalesce(v_st.max_hp, 240)),
           hp = least(
             greatest(1, coalesce(v_st.max_hp, 240)),
             greatest(1, coalesce(v_pref_hp, v_st.max_hp, 240))
           )
     where id = v_row.id;
  end loop;
end;
$$;

-- ----------------------------------------------------------------------------
-- 3) 코어 캐릭터 RPC 정합성 갱신 (api_health, api_create_character, api_get_character, api_save_progress)
--    - 기존 시그니처 및 반환 구조 100% 하위 호환 유지, SET search_path = public 통일
-- ----------------------------------------------------------------------------

create or replace function public.api_health()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
begin
  return jsonb_build_object(
    'ok', true,
    'db_time', now(),
    'schema_version', '0011_alignment_and_pvp_rpcs'
  );
end;
$$;

create or replace function public.api_create_character(
  p_room text,
  p_name text,
  p_class text,
  p_pin text
)
returns jsonb
language plpgsql
security definer
set search_path = public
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
  v_st record;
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

  perform pg_advisory_xact_lock(hashtext('valtra_room_' || v_room));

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
  values ('anon_' || encode(extensions.gen_random_bytes(16), 'hex'))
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
    zone_id,
    last_x,
    last_y,
    hp,
    max_hp,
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
    'whisper_isle',
    'whisper_isle',
    13,
    15,
    240,
    240,
    120,
    extensions.crypt(v_pin, extensions.gen_salt('bf'))
  )
  returning id into v_char_id;

  insert into public.alignments (character_id, value, alignment_score, pk_count, lawful_kills)
  values (v_char_id, 500, 500, 0, 0)
  on conflict (character_id) do nothing;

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

  select * into v_st from public.calc_character_combat_stats(v_char_id);
  update public.characters
     set max_hp = greatest(1, coalesce(v_st.max_hp, 240)),
         hp = greatest(1, coalesce(v_st.max_hp, 240))
   where id = v_char_id;

  v_token := encode(extensions.gen_random_bytes(24), 'hex');
  v_token_hash := encode(extensions.digest(convert_to(v_token, 'UTF8'), 'sha256'), 'hex');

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

create or replace function public.api_get_character(p_token text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_token text := trim(coalesce(p_token, ''));
  v_token_hash text;
  v_char record;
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

  select coalesce(a.alignment_score, a.value, 500),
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

  select jsonb_build_object(
           'id', g.id,
           'name', g.name,
           'level', g.level,
           'rank', gm.role,
           'role', gm.role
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
      'created_at', v_char.created_at,
      'updated_at', v_char.updated_at
    ),
    'alignment', v_alignment,
    'alignment_detail', jsonb_build_object(
      'alignment_score', v_alignment,
      'tier', public.get_alignment_tier(v_alignment),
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
set search_path = public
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

  -- 1) 화이트리스트 외 키는 전부 무시하고 rejected에 기록 (power_score 위조 차단 유지)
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

  -- 2) level 검증: 1..40 범위 및 단조 비감소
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

  -- 3) exp 검증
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

  -- 4) cur / warehouse_cur 검증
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

  -- 5) last_map / zone_id 양방향 정합 검증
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

  -- 9) client_prefs 검증: jsonb object (8192바이트 이하)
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

  -- 9-B) hp / max_hp 패치 입력 검증
  if p_patch ? 'max_hp' then
    if jsonb_typeof(p_patch->'max_hp') = 'number'
       and round((p_patch->>'max_hp')::numeric)::int between 1 and 50000 then
      v_accepted := array_append(v_accepted, 'max_hp');
    else
      v_rejected := array_append(v_rejected, 'max_hp');
    end if;
  end if;

  if p_patch ? 'hp' then
    begin
      if jsonb_typeof(p_patch->'hp') = 'number' then
        v_tmp_int := round((p_patch->>'hp')::numeric)::int;
        if v_tmp_int between 0 and 50000 then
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

  -- 11) level 선반영 후 서버 권위 max_hp / hp / power_score 계산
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
      'power_score', v_new_power_score
    )
  );
end;
$$;

-- ----------------------------------------------------------------------------
-- 4) 서버 권위 성향·PvP RPC 3종 (SECURITY DEFINER + SET search_path = public)
-- ----------------------------------------------------------------------------

-- 4-1) api_alignment_get: 본인 또는 지정 캐릭터 성향치(0~1000)·구간·PK/심판 통계 조회
create or replace function public.api_alignment_get(
  p_session_token text,
  p_target_character_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_token text := trim(coalesce(p_session_token, ''));
  v_token_hash text;
  v_caller record;
  v_target_id uuid;
  v_align public.alignments%rowtype;
begin
  if v_token = '' then
    return jsonb_build_object('ok', false, 'code', 'INVALID_SESSION', 'error', 'INVALID_SESSION');
  end if;

  v_token_hash := encode(extensions.digest(convert_to(v_token, 'UTF8'), 'sha256'), 'hex');

  select c.id, c.room_code, c.name
    into v_caller
    from public.sessions s
    join public.characters c on c.id = s.character_id
   where s.token_hash = v_token_hash
     and s.expires_at > now()
     and c.deleted_at is null
   limit 1;

  if not found then
    return jsonb_build_object('ok', false, 'code', 'INVALID_SESSION', 'error', 'INVALID_SESSION');
  end if;

  v_target_id := coalesce(p_target_character_id, v_caller.id);

  if v_target_id <> v_caller.id then
    if not exists (
      select 1
        from public.characters tc
       where tc.id = v_target_id
         and tc.room_code = v_caller.room_code
         and tc.deleted_at is null
    ) then
      return jsonb_build_object('ok', false, 'code', 'TARGET_NOT_FOUND', 'error', 'TARGET_NOT_FOUND');
    end if;
  end if;

  insert into public.alignments (character_id, value, alignment_score, pk_count, lawful_kills)
  values (v_target_id, 500, 500, 0, 0)
  on conflict (character_id) do nothing;

  select *
    into v_align
    from public.alignments a
   where a.character_id = v_target_id
   limit 1;

  return jsonb_build_object(
    'ok', true,
    'character_id', v_target_id,
    'alignment_score', v_align.alignment_score,
    'tier', public.get_alignment_tier(v_align.alignment_score),
    'pk_count', v_align.pk_count,
    'lawful_kills', v_align.lawful_kills,
    'last_pvp_at', v_align.last_pvp_at,
    'updated_at', v_align.updated_at
  );
end;
$$;

-- 4-2) api_alignment_recover: 몬스터/보스 처치에 따른 성향치 회복 (FOR UPDATE + 1000 상한 클램프)
create or replace function public.api_alignment_recover(
  p_session_token text,
  p_monster_id text,
  p_monster_level integer default 1,
  p_is_boss boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_token text := trim(coalesce(p_session_token, ''));
  v_token_hash text;
  v_caller_id uuid;
  v_monster_id text := btrim(coalesce(p_monster_id, ''));
  v_mob_lv integer := least(100, greatest(1, coalesce(p_monster_level, 1)));
  v_is_boss boolean := coalesce(p_is_boss, false);
  v_align public.alignments%rowtype;
  v_raw_gain integer := 5;
  v_prev_score integer := 500;
  v_new_score integer := 500;
  v_actual_gain integer := 0;
  v_now timestamptz := now();
begin
  if v_token = '' then
    return jsonb_build_object('ok', false, 'code', 'INVALID_SESSION', 'error', 'INVALID_SESSION');
  end if;

  if v_monster_id = '' or char_length(v_monster_id) > 64 then
    return jsonb_build_object('ok', false, 'code', 'INVALID_MONSTER', 'error', 'INVALID_MONSTER');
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
    return jsonb_build_object('ok', false, 'code', 'INVALID_SESSION', 'error', 'INVALID_SESSION');
  end if;

  insert into public.alignments (character_id, value, alignment_score, pk_count, lawful_kills)
  values (v_caller_id, 500, 500, 0, 0)
  on conflict (character_id) do nothing;

  select *
    into v_align
    from public.alignments a
   where a.character_id = v_caller_id
     for update;

  if v_is_boss then
    v_raw_gain := 30;
  else
    v_raw_gain := least(15, greatest(5, v_mob_lv / 2));
  end if;

  v_prev_score := v_align.alignment_score;
  v_new_score := least(1000, greatest(0, v_prev_score + v_raw_gain));
  v_actual_gain := v_new_score - v_prev_score;

  update public.alignments
     set alignment_score = v_new_score,
         value = v_new_score,
         updated_at = v_now
   where character_id = v_caller_id;

  return jsonb_build_object(
    'ok', true,
    'character_id', v_caller_id,
    'monster_id', v_monster_id,
    'monster_level', v_mob_lv,
    'is_boss', v_is_boss,
    'previous_score', v_prev_score,
    'raw_gain', v_raw_gain,
    'gain', v_actual_gain,
    'alignment_score', v_new_score,
    'tier', public.get_alignment_tier(v_new_score),
    'pk_count', v_align.pk_count,
    'lawful_kills', v_align.lawful_kills
  );
end;
$$;

-- 4-3) api_pvp_attack: 결정론적 행 잠금(ORDER BY id ASC FOR UPDATE) 기반 PvP 공격·처치·성향 변동·카오틱 드롭 이전
create or replace function public.api_pvp_attack(
  p_session_token text,
  p_target_character_id uuid,
  p_attacker_zone text default null,
  p_target_zone text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_token text := trim(coalesce(p_session_token, ''));
  v_token_hash text;
  v_caller_id uuid;
  v_now timestamptz := now();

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

  v_atk_stats record;
  v_tgt_stats record;
  v_mitigation numeric;
  v_damage integer := 1;
  v_before_hp integer := 1;
  v_remain_hp integer := 0;
  v_respawn_hp integer := 1;

  v_victim_score integer := 500;
  v_victim_tier text := 'neutral';
  v_killer_prev_score integer := 500;
  v_killer_new_score integer := 500;
  v_killer_new_tier text := 'neutral';
  v_raw_delta integer := 0;
  v_is_pk boolean := false;
  v_is_lawful_kill boolean := false;
  v_new_pk_count integer := 0;
  v_new_lawful_kills integer := 0;

  v_exp_needed bigint := 110;
  v_raw_exp_loss bigint := 0;
  v_exp_lost bigint := 0;
  v_new_target_exp bigint := 0;

  v_victim_item public.character_items%rowtype;
  v_has_victim_item boolean := false;
  v_drop_is_equip boolean := false;
  v_existing_stack_id bigint := null;
  v_free_slot smallint := null;
  v_stolen_cur bigint := 0;
  v_new_target_cur bigint := 0;
  v_new_attacker_cur bigint := 0;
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

  -- 자기 자신 공격 원천 차단
  if v_caller_id = p_target_character_id then
    return jsonb_build_object(
      'ok', false,
      'code', 'SELF_ATTACK_NOT_ALLOWED',
      'reason', 'SELF_ATTACK_NOT_ALLOWED',
      'error', 'SELF_ATTACK_NOT_ALLOWED'
    );
  end if;

  -- 1) 교착 방지: 공격자·피격자 characters 행을 PK 오름차순(ORDER BY id ASC FOR UPDATE)으로 선잠금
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

  -- 두 캐릭터의 alignments 행 초기 보장 후 PK 오름차순 FOR UPDATE 잠금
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

  -- 2) 마을 안전지대 보호 (서버 DB zone_id/last_map 및 전달 구역 중 어느 하나라도 안전지대면 카오틱 여부 무관 차단)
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

  -- 3) 초보자 보호 (공격자 또는 피격자 level <= 5)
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

  -- 4) 아군 오사 방지 (동일 활성 파티 또는 동일 활성 결의단 소속)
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

  select exists (
           select 1
             from public.guild_members gm1
             join public.guild_members gm2 on gm2.guild_id = gm1.guild_id
             join public.guilds g on g.id = gm1.guild_id
            where gm1.character_id = v_attacker.id
              and gm2.character_id = v_target.id
              and gm1.status = 'joined'
              and gm2.status = 'joined'
              and g.status = 'active'
         )
    into v_same_guild;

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

  -- 5) 사망 상태 가드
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

  -- 6) 서버 권위 스탯 및 Stage 3 비율 방어(K=65, PvP 계수 0.7) 피해량 계산
  select * into v_atk_stats from public.calc_character_combat_stats(v_attacker.id);
  select * into v_tgt_stats from public.calc_character_combat_stats(v_target.id);

  if v_tgt_stats.def >= 0 then
    v_mitigation := 65.0 / (65.0 + v_tgt_stats.def::numeric);
  else
    v_mitigation := 2.0 - (65.0 / (65.0 - v_tgt_stats.def::numeric));
  end if;

  v_damage := greatest(
    1,
    floor(greatest(0, v_atk_stats.atk)::numeric * v_mitigation * 0.70 + 0.5)::int
  );

  v_before_hp := least(v_tgt_stats.max_hp, greatest(1, v_target.hp));
  v_remain_hp := greatest(0, v_before_hp - v_damage);

  -- 7) 비치명타(hp > 0): 피격자 HP 차감만 반영하고 즉시 반환
  if v_remain_hp > 0 then
    update public.characters
       set hp = v_remain_hp,
           max_hp = v_tgt_stats.max_hp,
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
      'attacker_id', v_attacker.id,
      'target_id', v_target.id,
      'zone', v_db_tgt_zone,
      'damage', v_damage,
      'attacker_atk', v_atk_stats.atk,
      'target_def', v_tgt_stats.def,
      'target_hp_before', v_before_hp,
      'target_hp_after', v_remain_hp,
      'target_max_hp', v_tgt_stats.max_hp,
      'attacker_alignment', v_atk_align.alignment_score,
      'attacker_tier', public.get_alignment_tier(v_atk_align.alignment_score),
      'target_alignment', v_tgt_align.alignment_score,
      'target_tier', public.get_alignment_tier(v_tgt_align.alignment_score),
      'loot', null
    );
  end if;

  -- 8) 치명타(hp <= 0): 원자적 처치·성향 변동·사망 페널티·카오틱 전리품 이전·즉시 안전지대 귀환
  v_victim_score := v_tgt_align.alignment_score;
  v_victim_tier := public.get_alignment_tier(v_victim_score);
  v_killer_prev_score := v_atk_align.alignment_score;

  if v_victim_tier = 'chaotic' then
    v_raw_delta := 50;
    v_is_pk := false;
    v_is_lawful_kill := true;
  elsif v_victim_tier = 'lawful' then
    v_raw_delta := -300;
    v_is_pk := true;
    v_is_lawful_kill := false;
  else
    v_raw_delta := -250;
    v_is_pk := true;
    v_is_lawful_kill := false;
  end if;

  v_killer_new_score := least(1000, greatest(0, v_killer_prev_score + v_raw_delta));
  v_killer_new_tier := public.get_alignment_tier(v_killer_new_score);
  v_new_pk_count := v_atk_align.pk_count + (case when v_is_pk then 1 else 0 end);
  v_new_lawful_kills := v_atk_align.lawful_kills + (case when v_is_lawful_kill then 1 else 0 end);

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

  -- 성향 구간별 사망 경험치 페널티 (현재 레벨 시작 경험치 0 하한 클램프 -> 레벨 다운 원천 방지)
  v_exp_needed := public.calc_level_exp_needed(v_target.level::int);
  v_new_target_exp := v_target.exp;
  v_exp_lost := 0;

  if v_victim_tier = 'neutral' and v_target.level > 5 and v_target.exp > 0 then
    v_raw_exp_loss := greatest(1::bigint, floor(v_exp_needed::numeric * 0.04)::bigint);
    v_new_target_exp := greatest(0::bigint, v_target.exp - v_raw_exp_loss);
    v_exp_lost := v_target.exp - v_new_target_exp;
  elsif v_victim_tier = 'chaotic' and v_target.level > 5 and v_target.exp > 0 then
    v_raw_exp_loss := greatest(1::bigint, floor(v_exp_needed::numeric * 0.10)::bigint);
    v_new_target_exp := greatest(0::bigint, v_target.exp - v_raw_exp_loss);
    v_exp_lost := v_target.exp - v_new_target_exp;
  end if;

  v_new_target_cur := v_target.cur;
  v_new_attacker_cur := v_attacker.cur;

  -- 카오틱 피격자(alignment_score < 300) 전리품 최대 1슬롯(또는 보유 크로니아 10%) 원자적 이전
  if v_victim_tier = 'chaotic' then
    perform 1
      from public.character_items ci
     where ci.character_id in (v_attacker.id, v_target.id)
     order by ci.id asc
       for update;

    select ci.*
      into v_victim_item
      from public.character_items ci
     where ci.character_id = v_target.id
       and ci.equipped = false
       and ci.bound = false
       and coalesce(ci.bag_slot, 0) between 0 and 99
       and ci.qty > 0
     order by (ci.equip_slot is not null or ci.enhance > 0) desc,
              ci.enhance desc,
              ci.bag_slot asc nulls last,
              ci.id asc
     limit 1;

    v_has_victim_item := found;

    if v_has_victim_item then
      v_drop_is_equip := (v_victim_item.equip_slot is not null or v_victim_item.enhance > 0);

      if v_drop_is_equip then
        select s::smallint
          into v_free_slot
          from generate_series(50, 99) as s
         where not exists (
                 select 1
                   from public.character_items kci
                  where kci.character_id = v_attacker.id
                    and kci.equipped = false
                    and kci.bag_slot = s::smallint
               )
         order by s asc
         limit 1;

        if v_free_slot is null then
          select s::smallint
            into v_free_slot
            from generate_series(0, 49) as s
           where not exists (
                   select 1
                     from public.character_items kci
                    where kci.character_id = v_attacker.id
                      and kci.equipped = false
                      and kci.bag_slot = s::smallint
                 )
           order by s asc
           limit 1;
        end if;

        if v_free_slot is not null then
          update public.character_items
             set character_id = v_attacker.id,
                 bag_slot = v_free_slot,
                 equipped = false
           where id = v_victim_item.id;

          v_loot := jsonb_build_object(
            'dropped', true,
            'kind', 'item',
            'item_row_id', v_victim_item.id,
            'item_id', v_victim_item.item_id,
            'enhance', v_victim_item.enhance,
            'qty', v_victim_item.qty,
            'equip_slot', v_victim_item.equip_slot,
            'to_bag_slot', v_free_slot
          );
        end if;
      else
        select kci.id
          into v_existing_stack_id
          from public.character_items kci
         where kci.character_id = v_attacker.id
           and kci.equipped = false
           and kci.equip_slot is null
           and kci.enhance = 0
           and kci.bound = false
           and coalesce(kci.bag_slot, 0) between 0 and 49
           and kci.item_id = v_victim_item.item_id
           and (kci.qty + v_victim_item.qty) <= 9999
         order by kci.bag_slot asc nulls last, kci.id asc
         limit 1;

        if v_existing_stack_id is not null then
          delete from public.character_items
           where id = v_victim_item.id;

          update public.character_items
             set qty = qty + v_victim_item.qty
           where id = v_existing_stack_id;

          v_loot := jsonb_build_object(
            'dropped', true,
            'kind', 'item',
            'item_row_id', v_existing_stack_id,
            'item_id', v_victim_item.item_id,
            'enhance', 0,
            'qty', v_victim_item.qty,
            'equip_slot', null,
            'merged_stack', true
          );
        else
          select s::smallint
            into v_free_slot
            from generate_series(0, 49) as s
           where not exists (
                   select 1
                     from public.character_items kci
                    where kci.character_id = v_attacker.id
                      and kci.equipped = false
                      and kci.bag_slot = s::smallint
                 )
           order by s asc
           limit 1;

          if v_free_slot is not null then
            update public.character_items
               set character_id = v_attacker.id,
                   bag_slot = v_free_slot,
                   equipped = false
             where id = v_victim_item.id;

            v_loot := jsonb_build_object(
              'dropped', true,
              'kind', 'item',
              'item_row_id', v_victim_item.id,
              'item_id', v_victim_item.item_id,
              'enhance', 0,
              'qty', v_victim_item.qty,
              'equip_slot', null,
              'to_bag_slot', v_free_slot
            );
          end if;
        end if;
      end if;
    end if;

    -- 미장착 가방 아이템이 없을 때(또는 이전된 아이템이 없고 크로니아를 보유한 경우) 보유 크로니아 10% 정수치 이전
    if not v_has_victim_item and v_target.cur > 0 then
      v_stolen_cur := floor(v_target.cur::numeric * 0.10)::bigint;
      if v_stolen_cur > 0 then
        v_new_target_cur := v_target.cur - v_stolen_cur;
        v_new_attacker_cur := v_attacker.cur + v_stolen_cur;

        update public.characters
           set cur = v_new_attacker_cur,
               updated_at = v_now
         where id = v_attacker.id;

        v_loot := jsonb_build_object(
          'dropped', true,
          'kind', 'currency',
          'cur_amount', v_stolen_cur
        );
      end if;
    end if;
  end if;

  -- 이중 사망·이중 드롭 방지: 같은 트랜잭션 내 피격자를 즉시 마을 안전지대('whisper_isle')로 귀환 및 부활 HP 복구
  v_respawn_hp := greatest(1, floor(v_tgt_stats.max_hp::numeric * 0.65)::int);

  update public.characters
     set hp = v_respawn_hp,
         max_hp = v_tgt_stats.max_hp,
         exp = v_new_target_exp,
         cur = v_new_target_cur,
         zone_id = 'whisper_isle',
         last_map = 'whisper_isle',
         last_x = 13,
         last_y = 15,
         client_prefs = jsonb_set(
           jsonb_set(
             jsonb_set(coalesce(client_prefs, '{}'::jsonb), '{hp}', to_jsonb(v_respawn_hp), true),
             '{x}',
             to_jsonb(13.0),
             true
           ),
           '{y}',
           to_jsonb(14.8),
           true
         ),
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
      'killed', true,
      'killer_alignment_before', v_killer_prev_score,
      'killer_alignment_after', v_killer_new_score,
      'killer_tier_after', v_killer_new_tier,
      'pk_count', v_new_pk_count,
      'lawful_kills', v_new_lawful_kills,
      'victim_alignment', v_victim_score,
      'victim_tier', v_victim_tier,
      'victim_exp_lost', v_exp_lost,
      'loot', v_loot
    ),
    true
  );

  return jsonb_build_object(
    'ok', true,
    'killed', true,
    'attacker_id', v_attacker.id,
    'target_id', v_target.id,
    'zone', v_db_tgt_zone,
    'respawn_zone', 'whisper_isle',
    'damage', v_damage,
    'attacker_atk', v_atk_stats.atk,
    'target_def', v_tgt_stats.def,
    'target_hp_before', v_before_hp,
    'target_hp_after', 0,
    'target_respawn_hp', v_respawn_hp,
    'target_max_hp', v_tgt_stats.max_hp,
    'target_exp_lost', v_exp_lost,
    'target_exp_after', v_new_target_exp,
    'attacker_alignment_before', v_killer_prev_score,
    'attacker_alignment', v_killer_new_score,
    'attacker_alignment_delta', v_killer_new_score - v_killer_prev_score,
    'attacker_tier', v_killer_new_tier,
    'pk_count', v_new_pk_count,
    'lawful_kills', v_new_lawful_kills,
    'target_alignment', v_victim_score,
    'target_tier', v_victim_tier,
    'loot', v_loot
  );
end;
$$;

-- ----------------------------------------------------------------------------
-- 5) RPC 실행 권한 정리 (anon, authenticated 실행 허용)
-- ----------------------------------------------------------------------------
revoke all on function public.api_health() from public;
revoke all on function public.api_create_character(text, text, text, text) from public;
revoke all on function public.api_get_character(text) from public;
revoke all on function public.api_save_progress(text, jsonb) from public;
revoke all on function public.api_alignment_get(text, uuid) from public;
revoke all on function public.api_alignment_recover(text, text, integer, boolean) from public;
revoke all on function public.api_pvp_attack(text, uuid, text, text) from public;

grant execute on function public.api_health() to anon, authenticated;
grant execute on function public.api_create_character(text, text, text, text) to anon, authenticated;
grant execute on function public.api_get_character(text) to anon, authenticated;
grant execute on function public.api_save_progress(text, jsonb) to anon, authenticated;
grant execute on function public.api_alignment_get(text, uuid) to anon, authenticated;
grant execute on function public.api_alignment_recover(text, text, integer, boolean) to anon, authenticated;
grant execute on function public.api_pvp_attack(text, uuid, text, text) to anon, authenticated;
