-- ============================================================================
-- 20261229130000_phase_c7_sanctuary_war_imprint.sql
-- Phase C7: 20인 스케일 결의단 엔드 콘텐츠 '결의단 성소 각인전'
--   1) 20번째 신규 테이블 생성 0건 (전용 19개 테이블 고정, public.guilds 멱등 컬럼 확장)
--   2) 결정론적 각인전 주기/위상 보조 함수 get_sanctuary_war_state(timestamptz) (외부 비공개)
--   3) api_submit_sanctuary_score: 20초 배치 점수 정산, 단일 배치 상한 캡(600), batch_key 멱등 중복 차단
--   4) api_imprint_sanctuary: 제단 위치·최소 점수(150)·1위 결의단 단장/간부 검증, 수호 기간 갱신,
--      비귀속(bound=false) 승리 보급품 4종 공용 창고 멱등 입고, notices 등극 공지 및 audit_log 기록
--   5) C6 최신본 기반 기존 RPC 통합 갱신 (api_guild_get_state, api_social_snapshot, api_get_character,
--      api_shop_buy 비혼돈 수호 결의단 -5% 감면, api_save_progress 맵 화이트리스트 및 +3% HP,
--      api_pvp_attack 활성 각인전 결의단 간 공식 교전 성향/현상금/성소 속박 면책, api_health)
--
-- [GOWON 공유 Supabase 불가침 선언]
-- - 타 앱 보호 테이블 8종은 조회·수정·삭제·권한 변경을 일절 수행하지 않는다.
-- - 모든 DDL은 100% 멱등(IF NOT EXISTS / DROP CONSTRAINT IF EXISTS / CREATE OR REPLACE)으로 작성한다.
-- - 모든 SECURITY DEFINER 함수는 SET search_path = public, extensions 를 명시한다.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1) public.guilds 성소 각인전 컬럼·제약·인덱스 멱등 확장 (신규 테이블 0건)
-- ----------------------------------------------------------------------------
alter table public.guilds
  add column if not exists sanctuary_cycle_id text default null;

alter table public.guilds
  add column if not exists sanctuary_score bigint not null default 0;

alter table public.guilds
  add column if not exists sanctuary_holder_until timestamptz default null;

alter table public.guilds
  add column if not exists sanctuary_reward_cycle text default null;

alter table public.guilds
  drop constraint if exists guilds_sanctuary_score_nonneg_chk;

alter table public.guilds
  add constraint guilds_sanctuary_score_nonneg_chk
  check (sanctuary_score >= 0);

create index if not exists idx_guilds_room_sanctuary_holder
  on public.guilds (room_code, sanctuary_holder_until desc)
  where status = 'active';

create index if not exists idx_guilds_room_sanctuary_score
  on public.guilds (room_code, sanctuary_cycle_id, sanctuary_score desc)
  where status = 'active';

-- ----------------------------------------------------------------------------
-- 2) 내부 결정론적 각인전 주기·위상 계산 보조 함수 (src/core/sanctuaryWar.js 와 1:1 일치)
--    - 4시간(14,400초) 주기: 0~1,199초 active(20분) / 1,200~1,799초 cooldown(10분) / 나머지 standby
-- ----------------------------------------------------------------------------
create or replace function public.get_sanctuary_war_state(
  p_now timestamptz default now()
)
returns table (
  cycle_id text,
  cycle_index bigint,
  phase_id text,
  is_war_active boolean,
  can_imprint boolean,
  cycle_start_at timestamptz,
  active_end_at timestamptz,
  cooldown_end_at timestamptz,
  cycle_end_at timestamptz,
  holder_until_at timestamptz
)
language sql
immutable
set search_path = public
as $$
  with base as (
    select floor(extract(epoch from coalesce(p_now, clock_timestamp())))::bigint as epoch_sec
  ),
  calc as (
    select
      epoch_sec,
      floor(epoch_sec::numeric / 14400.0)::bigint as c_idx,
      (floor(epoch_sec::numeric / 14400.0)::bigint * 14400::bigint) as c_start_sec
    from base
  )
  select
    ('sw_' || c_idx::text) as cycle_id,
    c_idx as cycle_index,
    case
      when (epoch_sec - c_start_sec) < 1200 then 'active'
      when (epoch_sec - c_start_sec) < 1800 then 'cooldown'
      else 'standby'
    end as phase_id,
    ((epoch_sec - c_start_sec) < 1200) as is_war_active,
    ((epoch_sec - c_start_sec) < 1800) as can_imprint,
    to_timestamp(c_start_sec) as cycle_start_at,
    to_timestamp(c_start_sec + 1200) as active_end_at,
    to_timestamp(c_start_sec + 1800) as cooldown_end_at,
    to_timestamp(c_start_sec + 14400) as cycle_end_at,
    to_timestamp(c_start_sec + 14400 + 1200) as holder_until_at
  from calc;
$$;

revoke all on function public.get_sanctuary_war_state(timestamptz) from public, anon, authenticated;

-- ----------------------------------------------------------------------------
-- 3) api_health: Phase C7 스키마 버전 및 성소 각인전 메타 노출 (C1~C6 메타 100% 보존)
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
    'schema_version', '20261229130000_phase_c7_sanctuary_war_imprint',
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
    'party_exp_bonus_pct', jsonb_build_object('1', 100, '2', 130, '3', 155, '4', 180)
  );
end;
$$;

-- ----------------------------------------------------------------------------
-- 4) api_submit_sanctuary_score:
--    - 20초 주기 배치(또는 보스 처치/제단 각인 직전) 점수 정산
--    - 세션·소속 결의단·결의의 성소(sanctuary_citadel) 위치·활성 위상 검증
--    - 단일 배치 상한 캡(600점) 및 p_batch_key 중복 정산 방지
--    - guilds FOR UPDATE 잠금 하에 회차 전환 시 이전 점수 자동 리셋 후 누적
-- ----------------------------------------------------------------------------
create or replace function public.api_submit_sanctuary_score(
  p_session_token text,
  p_cycle_id text,
  p_score_delta integer,
  p_batch_key text
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_token text := trim(coalesce(p_session_token, ''));
  v_cycle_id text := trim(coalesce(p_cycle_id, ''));
  v_batch_key text := trim(coalesce(p_batch_key, ''));
  v_token_hash text;
  v_now timestamptz := now();
  v_war record;
  v_caller record;
  v_char_zone text;
  v_guild public.guilds%rowtype;
  v_my_role text := null;
  v_batch_cap constant integer := 600;
  v_applied_delta integer := 0;
  v_was_capped boolean := false;
  v_prev_score bigint := 0;
  v_next_score bigint := 0;
  v_top_guilds jsonb := '[]'::jsonb;
begin
  if v_token = '' then
    return jsonb_build_object('ok', false, 'code', 'INVALID_SESSION', 'error', 'Invalid or expired session token');
  end if;

  if v_cycle_id = '' or v_cycle_id !~ '^sw_-?[0-9]+$' then
    return jsonb_build_object('ok', false, 'code', 'INVALID_CYCLE_ID', 'error', 'Invalid sanctuary war cycle id');
  end if;

  if v_batch_key = '' or char_length(v_batch_key) < 3 or char_length(v_batch_key) > 128 then
    return jsonb_build_object('ok', false, 'code', 'INVALID_BATCH_KEY', 'error', 'Batch key must be 3..128 characters');
  end if;

  if p_score_delta is null or p_score_delta <= 0 then
    return jsonb_build_object('ok', false, 'code', 'INVALID_SCORE_DELTA', 'error', 'Score delta must be positive');
  end if;

  v_token_hash := encode(extensions.digest(convert_to(v_token, 'UTF8'), 'sha256'), 'hex');

  select c.id, c.room_code, c.name, c.last_map, c.zone_id
    into v_caller
    from public.sessions s
    join public.characters c on c.id = s.character_id
   where s.token_hash = v_token_hash
     and s.expires_at > v_now
     and c.deleted_at is null
   limit 1;

  if not found then
    return jsonb_build_object('ok', false, 'code', 'INVALID_SESSION', 'error', 'Invalid or expired session token');
  end if;

  select * into v_war from public.get_sanctuary_war_state(v_now);

  if not coalesce(v_war.is_war_active, false) then
    return jsonb_build_object(
      'ok', false,
      'code', 'WAR_NOT_ACTIVE',
      'server_cycle_id', v_war.cycle_id,
      'phase_id', v_war.phase_id,
      'error', '성소 각인전 진행 시간에만 각인 점수를 정산할 수 있습니다.'
    );
  end if;

  if v_war.cycle_id <> v_cycle_id then
    return jsonb_build_object(
      'ok', false,
      'code', 'CYCLE_MISMATCH',
      'server_cycle_id', v_war.cycle_id,
      'requested_cycle_id', v_cycle_id,
      'error', '각인전 회차 정보가 서버 시각과 일치하지 않습니다.'
    );
  end if;

  v_char_zone := lower(coalesce(nullif(btrim(v_caller.zone_id), ''), nullif(btrim(v_caller.last_map), ''), ''));
  if v_char_zone <> 'sanctuary_citadel' then
    return jsonb_build_object(
      'ok', false,
      'code', 'OUTSIDE_SANCTUARY',
      'current_zone', v_char_zone,
      'error', '결의의 성소 전장 내부에서만 각인 점수를 정산할 수 있습니다.'
    );
  end if;

  select g.*, gm.role
    into v_guild
    from public.guild_members gm
    join public.guilds g on g.id = gm.guild_id
   where gm.character_id = v_caller.id
     and gm.status = 'joined'
     and g.status = 'active'
     for update of g;

  if not found then
    return jsonb_build_object(
      'ok', false,
      'code', 'NOT_IN_GUILD',
      'error', '결의단 소속 캐릭터만 성소 각인 점수를 획득할 수 있습니다.'
    );
  end if;

  select gm.role
    into v_my_role
    from public.guild_members gm
   where gm.guild_id = v_guild.id
     and gm.character_id = v_caller.id
     and gm.status = 'joined'
   limit 1;

  -- 동일 batch_key 중복 정산 멱등 차단 (guilds FOR UPDATE 잠금 내부에서 직렬 검증)
  if exists (
    select 1
      from public.audit_log al
     where al.rpc_name = 'api_submit_sanctuary_score'
       and al.ok = true
       and al.actor_character_id = v_caller.id
       and al.created_at >= (v_now - interval '6 hours')
       and coalesce(al.payload ->> 'batch_key', '') = v_batch_key
  ) then
    v_next_score := case
      when v_guild.sanctuary_cycle_id = v_cycle_id then greatest(0::bigint, coalesce(v_guild.sanctuary_score, 0))
      else 0::bigint
    end;

    select coalesce(
             jsonb_agg(
               jsonb_build_object(
                 'guild_id', t.id,
                 'guild_name', t.name,
                 'score', t.sanctuary_score,
                 'is_holder', (t.sanctuary_holder_until is not null and t.sanctuary_holder_until > v_now)
               )
             ),
             '[]'::jsonb
           )
      into v_top_guilds
      from (
        select g2.id, g2.name, g2.sanctuary_score, g2.sanctuary_holder_until
          from public.guilds g2
         where g2.room_code = v_caller.room_code
           and g2.status = 'active'
           and g2.sanctuary_cycle_id = v_cycle_id
           and g2.sanctuary_score > 0
         order by g2.sanctuary_score desc, g2.updated_at asc, g2.id asc
         limit 10
      ) t;

    return jsonb_build_object(
      'ok', true,
      'duplicate_batch', true,
      'cycle_id', v_cycle_id,
      'batch_key', v_batch_key,
      'guild_id', v_guild.id,
      'guild_name', v_guild.name,
      'applied_delta', 0,
      'capped', false,
      'guild_score', v_next_score,
      'top_guilds', v_top_guilds
    );
  end if;

  v_applied_delta := least(v_batch_cap, greatest(1, p_score_delta));
  v_was_capped := (p_score_delta > v_batch_cap);

  v_prev_score := case
    when v_guild.sanctuary_cycle_id = v_cycle_id then greatest(0::bigint, coalesce(v_guild.sanctuary_score, 0))
    else 0::bigint
  end;
  v_next_score := v_prev_score + v_applied_delta::bigint;

  update public.guilds
     set sanctuary_cycle_id = v_cycle_id,
         sanctuary_score = v_next_score,
         updated_at = v_now
   where id = v_guild.id;

  insert into public.audit_log (rpc_name, actor_character_id, payload, ok)
  values (
    'api_submit_sanctuary_score',
    v_caller.id,
    jsonb_build_object(
      'guild_id', v_guild.id,
      'guild_name', v_guild.name,
      'role', v_my_role,
      'cycle_id', v_cycle_id,
      'batch_key', v_batch_key,
      'requested_delta', p_score_delta,
      'applied_delta', v_applied_delta,
      'capped', v_was_capped,
      'guild_score_before', v_prev_score,
      'guild_score_after', v_next_score
    ),
    true
  );

  select coalesce(
           jsonb_agg(
             jsonb_build_object(
               'guild_id', t.id,
               'guild_name', t.name,
               'score', t.sanctuary_score,
               'is_holder', (t.sanctuary_holder_until is not null and t.sanctuary_holder_until > v_now)
             )
           ),
           '[]'::jsonb
         )
    into v_top_guilds
    from (
      select g2.id, g2.name, g2.sanctuary_score, g2.sanctuary_holder_until
        from public.guilds g2
       where g2.room_code = v_caller.room_code
         and g2.status = 'active'
         and g2.sanctuary_cycle_id = v_cycle_id
         and g2.sanctuary_score > 0
       order by g2.sanctuary_score desc, g2.updated_at asc, g2.id asc
       limit 10
    ) t;

  return jsonb_build_object(
    'ok', true,
    'duplicate_batch', false,
    'cycle_id', v_cycle_id,
    'batch_key', v_batch_key,
    'guild_id', v_guild.id,
    'guild_name', v_guild.name,
    'requested_delta', p_score_delta,
    'applied_delta', v_applied_delta,
    'capped', v_was_capped,
    'guild_score', v_next_score,
    'top_guilds', v_top_guilds
  );
end;
$$;

-- ----------------------------------------------------------------------------
-- 5) api_imprint_sanctuary:
--    - 결의의 성소 중앙 각인의 제단(19, 19 · 반경 3.5타일) 위치 검증
--    - 최소 요구 각인 점수(150점) 달성 현재 회차 1위 결의단의 단장/간부 권한 검증
--    - 승리 결의단 sanctuary_holder_until 갱신 및 기존 타 결의단 보유 해제
--    - sanctuary_reward_cycle <> p_cycle_id 일 때만 비귀속(bound=false) 승리 보급품 4종을
--      guild_warehouse_items 에 멱등 입고 (C1-B 귀속 창고 차단 제약 100% 호환)
--    - public.notices 수호 결의단 등극 공지 및 public.audit_log 기록
-- ----------------------------------------------------------------------------
create or replace function public.api_imprint_sanctuary(
  p_session_token text,
  p_cycle_id text
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_token text := trim(coalesce(p_session_token, ''));
  v_cycle_id text := trim(coalesce(p_cycle_id, ''));
  v_token_hash text;
  v_now timestamptz := now();
  v_war record;
  v_caller public.characters%rowtype;
  v_char_zone text;
  v_pos_x numeric;
  v_pos_y numeric;
  v_altar_dist numeric;
  v_my_guild_id uuid := null;
  v_my_role text := null;
  v_my_guild public.guilds%rowtype;
  v_min_score constant bigint := 150;
  v_my_score bigint := 0;
  v_top_guild_id uuid := null;
  v_reward_granted boolean := false;
  v_reward_items jsonb := '[]'::jsonb;
  v_sup record;
  v_existing_wh_id uuid := null;
  v_wh_id uuid := null;
  v_notice_msg text;
begin
  if v_token = '' then
    return jsonb_build_object('ok', false, 'code', 'INVALID_SESSION', 'error', 'Invalid or expired session token');
  end if;

  if v_cycle_id = '' or v_cycle_id !~ '^sw_-?[0-9]+$' then
    return jsonb_build_object('ok', false, 'code', 'INVALID_CYCLE_ID', 'error', 'Invalid sanctuary war cycle id');
  end if;

  v_token_hash := encode(extensions.digest(convert_to(v_token, 'UTF8'), 'sha256'), 'hex');

  select c.*
    into v_caller
    from public.sessions s
    join public.characters c on c.id = s.character_id
   where s.token_hash = v_token_hash
     and s.expires_at > v_now
     and c.deleted_at is null
   limit 1;

  if not found then
    return jsonb_build_object('ok', false, 'code', 'INVALID_SESSION', 'error', 'Invalid or expired session token');
  end if;

  select * into v_war from public.get_sanctuary_war_state(v_now);

  if not coalesce(v_war.can_imprint, false) then
    return jsonb_build_object(
      'ok', false,
      'code', 'WAR_NOT_OPEN',
      'server_cycle_id', v_war.cycle_id,
      'phase_id', v_war.phase_id,
      'error', '성소 각인전 진행 또는 정산 시간에만 성물을 각인할 수 있습니다.'
    );
  end if;

  if v_war.cycle_id <> v_cycle_id then
    return jsonb_build_object(
      'ok', false,
      'code', 'CYCLE_MISMATCH',
      'server_cycle_id', v_war.cycle_id,
      'requested_cycle_id', v_cycle_id,
      'error', '각인전 회차 정보가 서버 시각과 일치하지 않습니다.'
    );
  end if;

  -- 교착 방지를 위해 해당 room_code 의 활성 결의단 전체를 id 오름차순으로 FOR UPDATE 잠금
  perform 1
    from public.guilds g
   where g.room_code = v_caller.room_code
     and g.status = 'active'
   order by g.id asc
     for update;

  select gm.guild_id, gm.role
    into v_my_guild_id, v_my_role
    from public.guild_members gm
    join public.guilds g on g.id = gm.guild_id
   where gm.character_id = v_caller.id
     and gm.status = 'joined'
     and g.status = 'active'
   limit 1;

  if v_my_guild_id is null then
    return jsonb_build_object('ok', false, 'code', 'NOT_IN_GUILD', 'error', '소속된 결의단이 없습니다.');
  end if;

  if coalesce(v_my_role, '') not in ('leader', 'officer') then
    return jsonb_build_object(
      'ok', false,
      'status_code', 403,
      'code', 'FORBIDDEN_INSUFFICIENT_ROLE',
      'error', '결의단장 또는 간부만 각인의 제단에 성물을 각인할 수 있습니다.'
    );
  end if;

  select * into v_my_guild from public.guilds g where g.id = v_my_guild_id;

  v_char_zone := lower(coalesce(nullif(btrim(v_caller.zone_id), ''), nullif(btrim(v_caller.last_map), ''), ''));
  if v_char_zone <> 'sanctuary_citadel' then
    return jsonb_build_object(
      'ok', false,
      'code', 'NOT_ON_ALTAR',
      'error', '결의의 성소 중앙 [각인의 제단] 위에서만 성소를 각인할 수 있습니다.'
    );
  end if;

  if v_caller.client_prefs is not null
     and jsonb_typeof(v_caller.client_prefs -> 'x') = 'number'
     and jsonb_typeof(v_caller.client_prefs -> 'y') = 'number' then
    v_pos_x := (v_caller.client_prefs ->> 'x')::numeric;
    v_pos_y := (v_caller.client_prefs ->> 'y')::numeric;
    v_altar_dist := sqrt(power(v_pos_x - 19.0, 2) + power(v_pos_y - 19.0, 2));
    if v_altar_dist > 3.65 then
      return jsonb_build_object(
        'ok', false,
        'code', 'NOT_ON_ALTAR',
        'distance', round(v_altar_dist, 2),
        'error', '각인의 제단 반경(3.5타일) 안으로 이동한 뒤 다시 시도해주세요.'
      );
    end if;
  else
    v_pos_x := coalesce(v_caller.last_x, 0)::numeric;
    v_pos_y := coalesce(v_caller.last_y, 0)::numeric;
    v_altar_dist := sqrt(power(v_pos_x - 19.0, 2) + power(v_pos_y - 19.0, 2));
    if v_altar_dist > 4.25 then
      return jsonb_build_object(
        'ok', false,
        'code', 'NOT_ON_ALTAR',
        'distance', round(v_altar_dist, 2),
        'error', '각인의 제단 반경(3.5타일) 안으로 이동한 뒤 다시 시도해주세요.'
      );
    end if;
  end if;

  if v_my_guild.sanctuary_reward_cycle = v_cycle_id
     and v_my_guild.sanctuary_holder_until is not null
     and v_my_guild.sanctuary_holder_until > v_now then
    return jsonb_build_object(
      'ok', false,
      'code', 'ALREADY_IMPRINTED_CYCLE',
      'cycle_id', v_cycle_id,
      'holder_until', v_my_guild.sanctuary_holder_until,
      'error', '이번 회차 성소 각인이 이미 확정되었습니다.'
    );
  end if;

  v_my_score := case
    when v_my_guild.sanctuary_cycle_id = v_cycle_id then greatest(0::bigint, coalesce(v_my_guild.sanctuary_score, 0))
    else 0::bigint
  end;

  if v_my_score < v_min_score then
    return jsonb_build_object(
      'ok', false,
      'code', 'INSUFFICIENT_SCORE',
      'guild_score', v_my_score,
      'required_score', v_min_score,
      'error', '최소 요구 각인 점수(150점)를 달성해야 성소를 각인할 수 있습니다.'
    );
  end if;

  select g.id
    into v_top_guild_id
    from public.guilds g
   where g.room_code = v_caller.room_code
     and g.status = 'active'
     and g.sanctuary_cycle_id = v_cycle_id
     and g.sanctuary_score >= v_min_score
   order by g.sanctuary_score desc, g.updated_at asc, g.id asc
   limit 1;

  if v_top_guild_id is distinct from v_my_guild.id then
    return jsonb_build_object(
      'ok', false,
      'code', 'NOT_TOP_GUILD',
      'guild_score', v_my_score,
      'top_guild_id', v_top_guild_id,
      'error', '현재 회차 각인 점수 1위 결의단만 성소를 각인할 수 있습니다.'
    );
  end if;

  -- 기존 타 결의단 수호 자격 해제
  update public.guilds
     set sanctuary_holder_until = null,
         updated_at = v_now
   where room_code = v_caller.room_code
     and id <> v_my_guild.id
     and sanctuary_holder_until is not null;

  -- 회차당 최초 1회 비귀속(bound=false) 승리 보급품 4종 공용 창고 멱등 입고
  if v_my_guild.sanctuary_reward_cycle is distinct from v_cycle_id then
    perform 1
      from public.guild_warehouse_items gwi
     where gwi.guild_id = v_my_guild.id
     order by gwi.id asc
       for update;

    for v_sup in
      select *
        from (
          values
            ('blessed_scroll'::text,        2::integer),
            ('soul_bond_stone'::text,      10::integer),
            ('holy_water'::text,            8::integer),
            ('whisper_return_scroll'::text, 10::integer)
        ) as pkg(item_id, qty)
    loop
      v_existing_wh_id := null;
      select gwi.id
        into v_existing_wh_id
        from public.guild_warehouse_items gwi
       where gwi.guild_id = v_my_guild.id
         and gwi.item_id = v_sup.item_id
         and gwi.enhance = 0
         and gwi.equip_slot is null
         and gwi.bound = false
         and not coalesce((gwi.meta ->> 'is_equipment')::boolean, false)
       order by gwi.created_at asc, gwi.id asc
       limit 1;

      if v_existing_wh_id is not null then
        update public.guild_warehouse_items
           set qty = least(9999, qty + v_sup.qty),
               deposited_by = v_caller.id,
               updated_at = v_now
         where id = v_existing_wh_id
         returning id into v_wh_id;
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
          v_my_guild.id,
          v_sup.item_id,
          v_sup.qty,
          0,
          null,
          100,
          false,
          v_caller.id,
          jsonb_build_object(
            'is_equipment', false,
            'source', 'sanctuary_war',
            'cycle_id', v_cycle_id
          ),
          v_now,
          v_now
        )
        returning id into v_wh_id;
      end if;

      v_reward_items := v_reward_items || jsonb_build_array(
        jsonb_build_object(
          'warehouse_item_id', v_wh_id,
          'item_id', v_sup.item_id,
          'qty', v_sup.qty,
          'bound', false
        )
      );
    end loop;

    v_reward_granted := true;
  end if;

  update public.guilds
     set sanctuary_holder_until = v_war.holder_until_at,
         sanctuary_reward_cycle = case
           when v_reward_granted then v_cycle_id
           else coalesce(sanctuary_reward_cycle, v_cycle_id)
         end,
         updated_at = v_now
   where id = v_my_guild.id;

  v_notice_msg := left(
    '★ [' || v_my_guild.name || '] 결의단이 결의의 성소를 각인해 성소 수호 결의단에 등극했습니다!',
    60
  );

  insert into public.notices (room_code, character_id, name_snapshot, tone, message)
  values (v_caller.room_code, v_caller.id, v_caller.name, 'gold', v_notice_msg);

  insert into public.audit_log (rpc_name, actor_character_id, payload, ok)
  values (
    'api_imprint_sanctuary',
    v_caller.id,
    jsonb_build_object(
      'guild_id', v_my_guild.id,
      'guild_name', v_my_guild.name,
      'role', v_my_role,
      'cycle_id', v_cycle_id,
      'guild_score', v_my_score,
      'holder_until', v_war.holder_until_at,
      'reward_granted', v_reward_granted,
      'reward_items', v_reward_items,
      'notice_message', v_notice_msg
    ),
    true
  );

  return jsonb_build_object(
    'ok', true,
    'guild_id', v_my_guild.id,
    'guild_name', v_my_guild.name,
    'cycle_id', v_cycle_id,
    'guild_score', v_my_score,
    'holder_until', v_war.holder_until_at,
    'reward_granted', v_reward_granted,
    'reward_items', v_reward_items,
    'notice_message', v_notice_msg
  );
end;
$$;

-- ----------------------------------------------------------------------------
-- 6) api_guild_get_state & api_social_snapshot 통합 확장 (추가 백그라운드 폴링 0건)
--    - 현재 성소 수호 결의단(holder_guild_id, holder_guild_name, holder_until)과
--      현재 회차 상위 결의단 각인 점수 요약을 기존 45초 스냅샷 응답에 편승 반환
-- ----------------------------------------------------------------------------
create or replace function public.api_guild_get_state(
  p_session_token text,
  p_guild_id uuid default null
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
  v_war record;
  v_caller record;
  v_my_guild_id uuid := null;
  v_my_role text := null;
  v_target_guild_id uuid := null;
  v_guild public.guilds%rowtype;
  v_leader_name text := '';
  v_members_json jsonb := '[]'::jsonb;
  v_member_count int := 0;
  v_wh_item_count int := 0;
  v_wh_summary jsonb := null;
  v_public_guilds jsonb := '[]'::jsonb;
  v_holder_guild_id uuid := null;
  v_holder_guild_name text := null;
  v_holder_until timestamptz := null;
  v_top_guilds jsonb := '[]'::jsonb;
  v_sanctuary_war jsonb := null;
begin
  if v_token = '' then
    return jsonb_build_object('ok', false, 'code', 'INVALID_SESSION', 'error', 'INVALID_SESSION');
  end if;

  v_token_hash := encode(extensions.digest(convert_to(v_token, 'UTF8'), 'sha256'), 'hex');

  select c.id, c.room_code, c.name, c.class_id, c.level, c.cur
    into v_caller
    from public.sessions s
    join public.characters c on c.id = s.character_id
   where s.token_hash = v_token_hash
     and s.expires_at > v_now
     and c.deleted_at is null
   limit 1;

  if not found then
    return jsonb_build_object('ok', false, 'code', 'INVALID_SESSION', 'error', 'INVALID_SESSION');
  end if;

  select * into v_war from public.get_sanctuary_war_state(v_now);

  -- 현재 유효한 성소 수호 결의단 조회
  select g.id, g.name, g.sanctuary_holder_until
    into v_holder_guild_id, v_holder_guild_name, v_holder_until
    from public.guilds g
   where g.room_code = v_caller.room_code
     and g.status = 'active'
     and g.sanctuary_holder_until is not null
     and g.sanctuary_holder_until > v_now
   order by g.sanctuary_holder_until desc, g.updated_at desc
   limit 1;

  -- 현재 회차 상위 결의단 점수 요약
  select coalesce(
           jsonb_agg(
             jsonb_build_object(
               'guild_id', t.id,
               'guild_name', t.name,
               'leader_name', t.leader_name,
               'score', t.sanctuary_score,
               'member_count', t.member_count,
               'is_holder', (t.id = v_holder_guild_id)
             )
           ),
           '[]'::jsonb
         )
    into v_top_guilds
    from (
      select
        g2.id,
        g2.name,
        coalesce(lc.name, '') as leader_name,
        g2.sanctuary_score,
        coalesce(mc.cnt, 0) as member_count
      from public.guilds g2
      left join public.characters lc on lc.id = g2.leader_character_id
      left join lateral (
        select count(*)::int as cnt
          from public.guild_members gm3
         where gm3.guild_id = g2.id
           and gm3.status = 'joined'
      ) mc on true
     where g2.room_code = v_caller.room_code
       and g2.status = 'active'
       and g2.sanctuary_cycle_id = v_war.cycle_id
       and g2.sanctuary_score > 0
     order by g2.sanctuary_score desc, g2.updated_at asc, g2.id asc
     limit 10
    ) t;

  v_sanctuary_war := jsonb_build_object(
    'cycle_id', v_war.cycle_id,
    'phase_id', v_war.phase_id,
    'is_war_active', v_war.is_war_active,
    'can_imprint', v_war.can_imprint,
    'active_end_at', v_war.active_end_at,
    'cooldown_end_at', v_war.cooldown_end_at,
    'cycle_end_at', v_war.cycle_end_at,
    'holder_guild_id', v_holder_guild_id,
    'holder_guild_name', v_holder_guild_name,
    'holder_until', v_holder_until,
    'min_imprint_score', 150,
    'batch_score_cap', 600,
    'top_guilds', v_top_guilds
  );

  -- 본인 현재 소속 활성 결의단 확인
  select gm.guild_id, gm.role
    into v_my_guild_id, v_my_role
    from public.guild_members gm
    join public.guilds g on g.id = gm.guild_id
   where gm.character_id = v_caller.id
     and gm.status = 'joined'
     and g.status = 'active'
   limit 1;

  -- 같은 방의 활성 결의단 공개 요약 목록
  select coalesce(
           jsonb_agg(
             jsonb_build_object(
               'id', g.id,
               'name', g.name,
               'notice', g.notice,
               'level', g.level,
               'status', g.status,
               'leader_character_id', g.leader_character_id,
               'leader_name', coalesce(lc.name, ''),
               'member_count', coalesce(mc.cnt, 0),
               'max_members', g.max_members,
               'is_sanctuary_holder', (g.id = v_holder_guild_id),
               'sanctuary_holder_until', g.sanctuary_holder_until,
               'sanctuary_cycle_id', g.sanctuary_cycle_id,
               'sanctuary_score', case
                 when g.sanctuary_cycle_id = v_war.cycle_id then g.sanctuary_score
                 else 0
               end,
               'created_at', g.created_at
             )
             order by g.created_at asc
           ),
           '[]'::jsonb
         )
    into v_public_guilds
    from public.guilds g
    left join public.characters lc on lc.id = g.leader_character_id
    left join lateral (
      select count(*)::int as cnt
        from public.guild_members gm2
       where gm2.guild_id = g.id
         and gm2.status = 'joined'
    ) mc on true
   where g.room_code = v_caller.room_code
     and g.status = 'active';

  v_target_guild_id := coalesce(p_guild_id, v_my_guild_id);

  if v_target_guild_id is null then
    return jsonb_build_object(
      'ok', true,
      'character_id', v_caller.id,
      'my_role', null,
      'guild', null,
      'members', '[]'::jsonb,
      'warehouse_summary', null,
      'public_guilds', v_public_guilds,
      'sanctuary_war', v_sanctuary_war
    );
  end if;

  select *
    into v_guild
    from public.guilds g
   where g.id = v_target_guild_id
   limit 1;

  if not found then
    return jsonb_build_object('ok', false, 'code', 'GUILD_NOT_FOUND', 'error', 'GUILD_NOT_FOUND');
  end if;

  select coalesce(c.name, '')
    into v_leader_name
    from public.characters c
   where c.id = v_guild.leader_character_id;

  select count(*)::int,
         coalesce(
           jsonb_agg(
             jsonb_build_object(
               'character_id', c.id,
               'name', c.name,
               'class', c.class_id,
               'class_id', c.class_id,
               'level', c.level,
               'role', gm.role,
               'joined_at', gm.joined_at
             )
             order by
               (case gm.role when 'leader' then 0 when 'officer' then 1 else 2 end) asc,
               gm.joined_at asc,
               c.id asc
           ),
           '[]'::jsonb
         )
    into v_member_count, v_members_json
    from public.guild_members gm
    join public.characters c on c.id = gm.character_id
   where gm.guild_id = v_guild.id
     and gm.status = 'joined'
     and c.deleted_at is null;

  if v_my_guild_id is not null and v_my_guild_id = v_guild.id then
    select count(*)::int
      into v_wh_item_count
      from public.guild_warehouse_items gwi
     where gwi.guild_id = v_guild.id
       and gwi.qty > 0;

    v_wh_summary := jsonb_build_object(
      'warehouse_cur', greatest(0, coalesce(v_guild.warehouse_cur, v_guild.vault_cur, 0)),
      'item_count', v_wh_item_count
    );
  end if;

  return jsonb_build_object(
    'ok', true,
    'character_id', v_caller.id,
    'my_role', case when v_my_guild_id = v_guild.id then v_my_role else null end,
    'guild', jsonb_build_object(
      'id', v_guild.id,
      'room_code', v_guild.room_code,
      'name', v_guild.name,
      'notice', v_guild.notice,
      'level', v_guild.level,
      'status', v_guild.status,
      'leader_character_id', v_guild.leader_character_id,
      'leader_name', coalesce(v_leader_name, ''),
      'member_count', v_member_count,
      'max_members', v_guild.max_members,
      'warehouse_cur', case
        when v_my_guild_id = v_guild.id then greatest(0, coalesce(v_guild.warehouse_cur, v_guild.vault_cur, 0))
        else null
      end,
      'sanctuary_cycle_id', v_guild.sanctuary_cycle_id,
      'sanctuary_score', case
        when v_guild.sanctuary_cycle_id = v_war.cycle_id then v_guild.sanctuary_score
        else 0
      end,
      'is_sanctuary_holder', (v_guild.sanctuary_holder_until is not null and v_guild.sanctuary_holder_until > v_now),
      'sanctuary_holder_until', v_guild.sanctuary_holder_until,
      'sanctuary_reward_cycle', v_guild.sanctuary_reward_cycle,
      'created_at', v_guild.created_at,
      'updated_at', v_guild.updated_at
    ),
    'members', v_members_json,
    'warehouse_summary', v_wh_summary,
    'public_guilds', v_public_guilds,
    'sanctuary_war', v_sanctuary_war
  );
end;
$$;

create or replace function public.api_social_snapshot(
  p_session_token text,
  p_mail_limit integer default 30
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_token text := trim(coalesce(p_session_token, ''));
  v_lim int := least(greatest(coalesce(p_mail_limit, 30), 1), 100);
  v_party jsonb;
  v_align jsonb;
  v_trade jsonb;
  v_mail jsonb;
  v_guild jsonb;
begin
  if v_token = '' then
    return jsonb_build_object('ok', false, 'code', 'INVALID_SESSION', 'error', 'Invalid or expired session token');
  end if;

  v_party := public.api_party_get_state(v_token);
  if coalesce(v_party ->> 'code', '') = 'INVALID_SESSION' then
    return v_party;
  end if;

  v_align := public.api_alignment_get(v_token, null);
  v_trade := public.api_trade_get_state(v_token, null);
  v_mail := public.api_mail_list(v_token, 'inbox', v_lim);
  v_guild := public.api_guild_get_state(v_token, null);

  return jsonb_build_object(
    'ok', true,
    'alignment', v_align,
    'party', v_party,
    'trade', v_trade,
    'mail', v_mail,
    'guild', v_guild,
    'sanctuary_war', coalesce(v_guild -> 'sanctuary_war', null),
    'server_time', now()
  );
end;
$$;

-- ----------------------------------------------------------------------------
-- 7) api_get_character: C4(unlocked_skills) + C5(5단계 성향) + C6(동행) + C7(수호 결의단) 통합 반환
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

  v_token_hash := encode(digest(convert_to(v_token, 'UTF8'), 'sha256'), 'hex');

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
-- 8) api_shop_buy: C6 전체 31종 품목 + C5 혼돈 할증(+20%/+35% 우선) +
--    C7 성소 수호 결의단 비혼돈 5% 감면(0.95x, 9500 bps) 정밀 연동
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

  -- 서버 권위 상점 카탈로그 조회 (data/items.json SHOP_CATALOG 31종 1:1 동기화)
  select sc.unit_price, sc.stackable, sc.equip_slot
    into v_base_unit_price, v_stackable, v_equip_slot
    from (
      values
        -- 중첩 가능 소모품 (13종: 이동 주문서 2종, 정화의 성수, 영혼 결속석 포함)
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
-- 9) api_save_progress:
--    - C1-B bound_abyss_crystal 귀속(bound=true), C4 unlocked_skills, C6 동행 컬럼 보존
--    - sanctuary_citadel 포함 전 맵 화이트리스트 검증 및 수호 결의단 +3% 최대 HP 오라 반영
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
       and g.sanctuary_holder_until > now()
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

  -- 화이트리스트 외 키(unlocked_skills, unlocked_companions, power_score 등)는 전부 무시하고 rejected에 기록
  for v_key in select jsonb_object_keys(p_patch)
  loop
    if v_key not in (
      'level', 'exp', 'cur', 'warehouse_cur',
      'last_map', 'zone_id', 'last_x', 'last_y', 'stat_points',
      'hp', 'max_hp', 'alignment', 'items', 'client_prefs',
      'active_companion_id'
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
           'waveend_isle', 'wind_plain', 'dragon_valley', 'hellfire_plain',
           'abyss_labyrinth_1f', 'forgotten_crypt_b2', 'abyss_altar_b3',
           'sanctuary_citadel'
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
           'waveend_isle', 'wind_plain', 'dragon_valley', 'hellfire_plain',
           'abyss_labyrinth_1f', 'forgotten_crypt_b2', 'abyss_altar_b3',
           'sanctuary_citadel'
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

  -- items 검증 및 원자적 교체 (bound_abyss_crystal 귀속 강제 및 동행 소모품·계약석 비장착 검증 포함)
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

          if v_item_id in (
               'bound_abyss_crystal',
               'soul_bond_stone',
               'contract_ash_wolf',
               'contract_bone_sentinel',
               'contract_wind_spirit',
               'contract_ember_spirit'
             )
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

  -- unlocked_skills 및 unlocked_companions 컬럼은 절대 덮어쓰지 않고 서버 권위를 그대로 보존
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
         updated_at = now()
   where id = v_char.id;

  if v_new_level <> v_char.level
     or v_new_cur <> v_char.cur
     or v_new_warehouse_cur <> v_char.warehouse_cur
     or v_new_active_companion_id is distinct from v_char.active_companion_id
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
          'active_companion_id', v_char.active_companion_id
        ),
        'after', jsonb_build_object(
          'level', v_new_level,
          'exp', v_new_exp,
          'cur', v_new_cur,
          'warehouse_cur', v_new_warehouse_cur,
          'power_score', v_new_power_score,
          'active_companion_id', v_new_active_companion_id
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
      'active_companion_id', v_new_active_companion_id
    )
  );
end;
$$;

-- ----------------------------------------------------------------------------
-- 10) api_pvp_attack: C5 성향/현상금/성소 속박 규칙 보존 +
--     결의의 성소(sanctuary_citadel) 활성 각인전(active) 중 결의단 소속 캐릭터 간
--     공식 교전 처치 시 혼돈 성향 하락 페널티·현상금 징수·성소 속박 면책 동기화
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

  -- 1) 데드락 방지: character_id 오름차순으로 characters 및 alignments FOR UPDATE 선잠금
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

  -- 2) 안전지대 보호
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

  -- 3) PvP 초보자 교전 보호 (Lv <= 5)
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

  -- 4) 아군 오사 방지 및 소속 결의단/수호 결의단 확인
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

  -- 6) 성소 각인전 공식 교전 판정 (결의의 성소 + active 위상 + 양측 결의단 소속)
  select * into v_war from public.get_sanctuary_war_state(v_now);
  v_is_official_sanctuary_war := (
    lower(v_db_tgt_zone) = 'sanctuary_citadel'
    and coalesce(v_war.is_war_active, false)
    and v_att_guild_id is not null
    and v_tgt_guild_id is not null
    and v_att_guild_id <> v_tgt_guild_id
  );

  -- 7) 서버 권위 스탯 및 혼돈 대인(PvP) 피해 보정(+6% 혼돈 / +10% 심연의 혼돈) + 수호 결의단 HP +3%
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

  -- 8) 비치명타(hp > 0): 피격자 HP 차감만 반영하고 즉시 반환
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

  -- 9) 치명타(hp <= 0): 성소 각인전 공식 교전 시 성향·현상금·성소 속박 면책 / 그 외 기존 C5 규칙 정산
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

  -- 10) 5단계 성향 기반 사망 경험치 페널티 (Lv.1~10 초보자 보호 0%, Lv.60 만렙 0)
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

  -- 11) 무인플레이션 혼돈 현상금 정산 (성소 각인전 공식 교전 시 현상금 징수 0 면책)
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

  -- 12) 혼돈 사망 성소 속박(공식 각인전 교전 시 0초 면책) 및 속삭임 섬 즉시 후송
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

  -- 13) 감사 로그 기록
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
-- 11) 함수 실행 권한 명시적 회수 및 부여 + PostgREST 스키마 캐시 리로드
-- ----------------------------------------------------------------------------
revoke all on function public.api_health() from public;
revoke all on function public.api_submit_sanctuary_score(text, text, integer, text) from public;
revoke all on function public.api_imprint_sanctuary(text, text) from public;
revoke all on function public.api_guild_get_state(text, uuid) from public;
revoke all on function public.api_social_snapshot(text, integer) from public;
revoke all on function public.api_get_character(text) from public;
revoke all on function public.api_shop_buy(text, text, integer) from public;
revoke all on function public.api_save_progress(text, jsonb) from public;
revoke all on function public.api_pvp_attack(text, uuid, text, text) from public;

grant execute on function public.api_health() to anon, authenticated;
grant execute on function public.api_submit_sanctuary_score(text, text, integer, text) to anon, authenticated;
grant execute on function public.api_imprint_sanctuary(text, text) to anon, authenticated;
grant execute on function public.api_guild_get_state(text, uuid) to anon, authenticated;
grant execute on function public.api_social_snapshot(text, integer) to anon, authenticated;
grant execute on function public.api_get_character(text) to anon, authenticated;
grant execute on function public.api_shop_buy(text, text, integer) to anon, authenticated;
grant execute on function public.api_save_progress(text, jsonb) to anon, authenticated;
grant execute on function public.api_pvp_attack(text, uuid, text, text) to anon, authenticated;

notify pgrst, 'reload schema';
