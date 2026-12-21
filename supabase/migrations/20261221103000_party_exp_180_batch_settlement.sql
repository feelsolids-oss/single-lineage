-- ============================================================================
-- 20261221103000_party_exp_180_batch_settlement.sql
-- 발트라 연대기 G3-2: 파티 경험치 배율 확장(100%/130%/155%/180%), 탱커 기여도 하한 정산,
--                     배치 정산 멱등 키/시퀀스 검증 및 비정상 페이로드 방어 RPC 갱신
-- - 재실행 가능한 100% 멱등(Idempotent) SQL (2회 연속 실행 시 오류 0건)
-- - 모든 SECURITY DEFINER 함수는 SET search_path = public, extensions 고정
-- - 기존 과거 마이그레이션 무수정 원칙 준수 (신규 타임스탬프 마이그레이션 추가)
-- - GOWON 공유 프로젝트 내 타 앱 보호 테이블(8종)은 절대 건드리지 않음:
--   gowon_accounts, gowon_rankings, gowon_lounge_chats, gowon_monthly_entries,
--   gowon_monthly_claims, gowon_attendance_claims, user_coupons, eosa_players
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1) parties: 배치 경험치 정산 멱등 키·시퀀스 추적 컬럼 멱등 추가 (신규 테이블 증설 없음)
-- ----------------------------------------------------------------------------
alter table public.parties
  add column if not exists last_exp_batch_seq bigint not null default 0,
  add column if not exists recent_exp_batches jsonb not null default '[]'::jsonb;

-- ----------------------------------------------------------------------------
-- 2) api_health: 스키마 버전 갱신 및 파티 경험치 배율 테이블(100/130/155/180%) 메타 노출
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
    'schema_version', '20261221103000_party_exp_180_batch_settlement',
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
-- 3) api_party_distribute_exp:
--    - 구형 3인자 오버로드 제거 후 기본값 포함 단일 시그니처로 통합(PostgREST 모호성 차단)
--    - 활성 파티 인원수별 총 경험치 배율(1인 100% / 2인 130% / 3인 155% / 4인 180%) 적용
--    - 부풀려진 배율(>180% 또는 활성 인원 허용 배율 초과) -> PARTY_MULTIPLIER_EXCEEDED 거부
--    - 비소속 캐릭터 ID 페이로드(p_active_member_ids / p_contributions) -> NON_PARTY_MEMBER_PAYLOAD 거부
--    - 탱커(knight) 유효 교전 기여도 하한(0.22, 잠수 시 미적용) 및 정수 절사+최대잉여 분배(총합 초과 0건)
--    - 만렙(Lv.60) 도달자 EXP=0 클램핑 유지 및 성장 중 파티원 정상 분배·레벨업
--    - p_batch_key / p_batch_seq 기반 중복 정산 방지(duplicate_batch=true 캐시 응답)
-- ----------------------------------------------------------------------------
drop function if exists public.api_party_distribute_exp(text, integer, text);

create or replace function public.api_party_distribute_exp(
  p_session_token text,
  p_base_exp integer,
  p_monster_id text default null,
  p_batch_key text default null,
  p_active_member_ids uuid[] default null,
  p_bonus_pct integer default null,
  p_contributions jsonb default null,
  p_batch_seq bigint default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_token text := trim(coalesce(p_session_token, ''));
  v_token_hash text;
  v_clean_monster text := nullif(trim(coalesce(p_monster_id, '')), '');
  v_batch_key text := nullif(trim(coalesce(p_batch_key, '')), '');
  v_caller record;
  v_party public.parties%rowtype;
  v_member record;
  v_member_ids uuid[];
  v_active_ids uuid[];
  v_member_count int;
  v_active_count int;
  v_bonus_pct int;
  v_total_exp bigint;
  v_member_share bigint;
  v_caller_share bigint := 0;
  v_sum_distributed bigint := 0;
  v_cur_level smallint;
  v_cur_exp bigint;
  v_new_level smallint;
  v_new_exp bigint;
  v_need_to_cap bigint;
  v_applied_exp bigint;
  v_needed bigint;
  v_enhance_sum int;
  v_new_power int;
  v_st record;
  v_contrib_elem jsonb;
  v_raw_actor text;
  v_alloc_map jsonb := '{}'::jsonb;
  v_cached_response jsonb := null;
  v_recent_batches jsonb := '[]'::jsonb;
  v_response jsonb;
  v_distributions jsonb := '[]'::jsonb;
  v_is_active boolean;
  v_is_clamped boolean;
  v_now timestamptz := now();
begin
  if v_token = '' then
    return jsonb_build_object('ok', false, 'code', 'INVALID_SESSION', 'error', 'Invalid or expired session token');
  end if;

  if p_base_exp is null or p_base_exp <= 0 then
    return jsonb_build_object('ok', false, 'code', 'INVALID_EXP', 'error', 'p_base_exp must be a positive integer');
  end if;

  if p_base_exp > 100000 then
    return jsonb_build_object('ok', false, 'code', 'EXP_CAP_EXCEEDED', 'error', 'p_base_exp exceeds maximum allowed single-batch cap (100000)');
  end if;

  if v_clean_monster is not null and char_length(v_clean_monster) > 64 then
    return jsonb_build_object('ok', false, 'code', 'INVALID_MONSTER_ID', 'error', 'p_monster_id is too long');
  end if;

  if v_batch_key is not null and char_length(v_batch_key) > 128 then
    return jsonb_build_object('ok', false, 'code', 'INVALID_BATCH_KEY', 'error', 'p_batch_key is too long');
  end if;

  if p_batch_seq is not null and p_batch_seq <= 0 then
    return jsonb_build_object('ok', false, 'code', 'INVALID_BATCH_SEQ', 'error', 'p_batch_seq must be positive');
  end if;

  v_token_hash := encode(extensions.digest(convert_to(v_token, 'UTF8'), 'sha256'), 'hex');

  select c.id, c.room_code, c.name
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

  select p.*
    into v_party
    from public.party_members pm
    join public.parties p on p.id = pm.party_id
   where pm.character_id = v_caller.id
     and pm.status = 'joined'
     and p.status = 'active'
     for update of p;

  if not found then
    return jsonb_build_object('ok', false, 'code', 'NOT_IN_PARTY', 'error', 'Caller is not in an active party');
  end if;

  select array_agg(c.id order by c.id asc)
    into v_member_ids
    from public.party_members pm
    join public.characters c on c.id = pm.character_id
   where pm.party_id = v_party.id
     and pm.status = 'joined'
     and c.deleted_at is null;

  v_member_count := coalesce(array_length(v_member_ids, 1), 0);

  if v_member_count < 1 or v_member_count > 4 then
    return jsonb_build_object('ok', false, 'code', 'INVALID_PARTY_SIZE', 'member_count', v_member_count);
  end if;

  -- [방어 1] 비소속 파티원 페이로드 차단 (p_active_member_ids / p_contributions)
  if p_active_member_ids is not null then
    if exists (
      select 1
        from unnest(p_active_member_ids) as uid
       where uid is null
          or not (uid = any(v_member_ids))
    ) then
      return jsonb_build_object(
        'ok', false,
        'code', 'NON_PARTY_MEMBER_PAYLOAD',
        'error', 'p_active_member_ids contains character outside active party'
      );
    end if;
  end if;

  if p_contributions is not null then
    if jsonb_typeof(p_contributions) <> 'array' then
      return jsonb_build_object(
        'ok', false,
        'code', 'INVALID_CONTRIBUTIONS_PAYLOAD',
        'error', 'p_contributions must be a JSON array'
      );
    end if;

    for v_contrib_elem in
      select value from jsonb_array_elements(p_contributions)
    loop
      if jsonb_typeof(v_contrib_elem) <> 'object' then
        return jsonb_build_object(
          'ok', false,
          'code', 'INVALID_CONTRIBUTIONS_PAYLOAD',
          'error', 'Each contribution entry must be a JSON object'
        );
      end if;

      v_raw_actor := trim(coalesce(
        v_contrib_elem->>'actorId',
        v_contrib_elem->>'actor_id',
        v_contrib_elem->>'characterId',
        v_contrib_elem->>'character_id',
        ''
      ));

      if v_raw_actor = '' or v_raw_actor !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
        return jsonb_build_object(
          'ok', false,
          'code', 'NON_PARTY_MEMBER_PAYLOAD',
          'error', 'Contribution entry contains invalid or non-party character_id'
        );
      end if;

      if not ((v_raw_actor::uuid) = any(v_member_ids)) then
        return jsonb_build_object(
          'ok', false,
          'code', 'NON_PARTY_MEMBER_PAYLOAD',
          'error', 'Contribution entry contains character outside active party'
        );
      end if;
    end loop;
  end if;

  -- [방어 2] 활성 파티원 집계 및 경험치 배율 상한 검증 (1인 100% / 2인 130% / 3인 155% / 4인 180%)
  if p_active_member_ids is null or coalesce(array_length(p_active_member_ids, 1), 0) = 0 then
    v_active_ids := v_member_ids;
  else
    select array_agg(distinct uid order by uid asc)
      into v_active_ids
      from unnest(array_append(p_active_member_ids, v_caller.id)) as uid
     where uid = any(v_member_ids);
  end if;

  v_active_count := coalesce(array_length(v_active_ids, 1), 0);
  if v_active_count < 1 or v_active_count > 4 then
    return jsonb_build_object('ok', false, 'code', 'INVALID_PARTY_SIZE', 'active_member_count', v_active_count);
  end if;

  v_bonus_pct := case v_active_count
    when 1 then 100
    when 2 then 130
    when 3 then 155
    when 4 then 180
    else 100
  end;

  if p_bonus_pct is not null then
    if p_bonus_pct < 100 or p_bonus_pct > 180 or p_bonus_pct > v_bonus_pct then
      return jsonb_build_object(
        'ok', false,
        'code', 'PARTY_MULTIPLIER_EXCEEDED',
        'error', 'Requested party EXP multiplier exceeds authoritative active cap',
        'allowed_bonus_pct', v_bonus_pct,
        'requested_bonus_pct', p_bonus_pct,
        'active_member_count', v_active_count
      );
    end if;
  end if;

  -- [방어 3] 배치 정산 멱등 키 중복 검사 (재시도·네트워크 지연 시 이중 지급 원천 차단)
  v_recent_batches := case
    when jsonb_typeof(v_party.recent_exp_batches) = 'array' then v_party.recent_exp_batches
    else '[]'::jsonb
  end;

  if v_batch_key is not null then
    select elem->'response'
      into v_cached_response
      from jsonb_array_elements(v_recent_batches) as elem
     where elem->>'batch_key' = v_batch_key
     limit 1;

    if v_cached_response is not null then
      return v_cached_response || jsonb_build_object('duplicate_batch', true);
    end if;
  end if;

  -- 파티원 전원 캐릭터 행을 결정론적(id 오름차순)으로 선잠금해 교착상태(Deadlock) 방지
  perform 1
    from public.characters c
   where c.id = any(v_member_ids)
     and c.deleted_at is null
   order by c.id asc
     for update;

  v_total_exp := floor((p_base_exp::numeric * v_bonus_pct::numeric) / 100.0)::bigint;

  -- [기여도 정규화 + 탱커(knight) 기여도 하한(0.22) + 절사 최대잉여 정수 분배(총합 초과 0건)]
  with raw_contrib as (
    select
      (trim(coalesce(
        elem->>'actorId',
        elem->>'actor_id',
        elem->>'characterId',
        elem->>'character_id'
      )))::uuid as cid,
      case
        when jsonb_typeof(coalesce(elem->'damageDealt', elem->'dealt')) = 'number'
          then greatest(0::numeric, (coalesce(elem->>'damageDealt', elem->>'dealt'))::numeric)
        else 0::numeric
      end as dealt,
      case
        when jsonb_typeof(coalesce(elem->'damageTaken', elem->'taken')) = 'number'
          then greatest(0::numeric, (coalesce(elem->>'damageTaken', elem->>'taken'))::numeric)
        else 0::numeric
      end as taken,
      case
        when jsonb_typeof(elem->'aggro') = 'number'
          then greatest(0::numeric, (elem->>'aggro')::numeric)
        else 0::numeric
      end as aggro,
      case
        when jsonb_typeof(coalesce(elem->'meleeHits', elem->'melee_hits')) = 'number'
          then greatest(0::bigint, floor((coalesce(elem->>'meleeHits', elem->>'melee_hits'))::numeric)::bigint)
        else 0::bigint
      end as melee_hits
    from jsonb_array_elements(
      case
        when p_contributions is not null and jsonb_typeof(p_contributions) = 'array' then p_contributions
        else '[]'::jsonb
      end
    ) as elem
  ),
  agg_contrib as (
    select
      cid,
      sum(dealt) as dealt,
      sum(taken) as taken,
      sum(aggro) as aggro,
      sum(melee_hits) as melee_hits
    from raw_contrib
    group by cid
  ),
  active_base as (
    select
      c.id as cid,
      lower(trim(coalesce(c.class_id, 'knight'))) as class_id,
      coalesce(ac.dealt, 0::numeric) as dealt,
      coalesce(ac.taken, 0::numeric) as taken,
      coalesce(ac.aggro, 0::numeric) as aggro,
      coalesce(ac.melee_hits, 0::bigint) as melee_hits,
      (
        coalesce(ac.dealt, 0) > 0
        or coalesce(ac.taken, 0) > 0
        or coalesce(ac.aggro, 0) > 0
        or coalesce(ac.melee_hits, 0) > 0
      ) as engaged
    from public.characters c
    left join agg_contrib ac on ac.cid = c.id
    where c.id = any(v_active_ids)
      and c.deleted_at is null
  ),
  totals as (
    select
      coalesce(sum(dealt), 0::numeric) as sum_dealt,
      coalesce(sum(taken), 0::numeric) as sum_taken,
      coalesce(sum(aggro), 0::numeric) as sum_aggro,
      coalesce(bool_or(engaged), false) as any_engaged,
      (case when coalesce(sum(dealt), 0) > 0 then 0.60::numeric else 0::numeric end)
      + (case when coalesce(sum(taken), 0) > 0 then 0.25::numeric else 0::numeric end)
      + (case when coalesce(sum(aggro), 0) > 0 then 0.15::numeric else 0::numeric end) as w_sum
    from active_base
  ),
  raw_scores as (
    select
      ab.cid,
      ab.class_id,
      ab.engaged,
      t.any_engaged,
      case
        when not t.any_engaged or t.w_sum <= 0 then 1.0::numeric / v_active_count::numeric
        else (
          (case when t.sum_dealt > 0 then 0.60::numeric * (ab.dealt / t.sum_dealt) else 0::numeric end)
          + (case when t.sum_taken > 0 then 0.25::numeric * (ab.taken / t.sum_taken) else 0::numeric end)
          + (case when t.sum_aggro > 0 then 0.15::numeric * (ab.aggro / t.sum_aggro) else 0::numeric end)
        ) / t.w_sum
      end as raw_val
    from active_base ab
    cross join totals t
  ),
  norm_scores as (
    select
      rs.cid,
      rs.class_id,
      rs.engaged,
      rs.any_engaged,
      case
        when coalesce(sum(rs.raw_val) over (), 0) <= 0 then 1.0::numeric / v_active_count::numeric
        else rs.raw_val / (sum(rs.raw_val) over ())
      end as norm_share,
      least(0.22::numeric, 1.0::numeric / v_active_count::numeric) as floor_share
    from raw_scores rs
  ),
  floor_flags as (
    select
      ns.*,
      (
        ns.any_engaged
        and ns.class_id = 'knight'
        and ns.engaged
        and ns.norm_share < ns.floor_share
      ) as floor_eligible
    from norm_scores ns
  ),
  floor_summary as (
    select
      count(*) filter (where floor_eligible)::int as elig_cnt,
      coalesce(sum(norm_share) filter (where not floor_eligible), 0::numeric) as sum_others,
      coalesce(max(floor_share), 0::numeric) as floor_share
    from floor_flags
  ),
  final_weights as (
    select
      ff.cid,
      round(
        case
          when fs.elig_cnt = 0 then ff.norm_share
          when ff.floor_eligible then
            case
              when fs.sum_others > 0 then fs.floor_share
              else 1.0::numeric / fs.elig_cnt::numeric
            end
          else
            case
              when fs.sum_others > 0 then
                ff.norm_share
                * greatest(0::numeric, 1.0::numeric - least(1.0::numeric, fs.elig_cnt::numeric * fs.floor_share))
                / fs.sum_others
              else 0::numeric
            end
        end,
        6
      ) as weight
    from floor_flags ff
    cross join floor_summary fs
  ),
  exact_alloc as (
    select
      fw.cid,
      fw.weight,
      case
        when coalesce(sum(fw.weight) over (), 0) <= 0 or fw.weight <= 0 or v_total_exp <= 0 then 0::numeric
        else (v_total_exp::numeric * fw.weight) / (sum(fw.weight) over ())
      end as exact_exp
    from final_weights fw
  ),
  floored as (
    select
      ea.cid,
      ea.weight,
      floor(ea.exact_exp)::bigint as base_share,
      row_number() over (
        order by
          case when ea.weight > 0 then 0 else 1 end asc,
          (ea.exact_exp - floor(ea.exact_exp)) desc,
          ea.cid::text asc
      ) as rem_rank,
      greatest(0::bigint, v_total_exp - coalesce(sum(floor(ea.exact_exp)::bigint) over (), 0::bigint)) as rem_budget
    from exact_alloc ea
  )
  select coalesce(
    jsonb_object_agg(
      fl.cid::text,
      (fl.base_share + (case when fl.weight > 0 and fl.rem_rank <= fl.rem_budget then 1::bigint else 0::bigint end))
    ),
    '{}'::jsonb
  )
  into v_alloc_map
  from floored fl;

  for v_member in
    select c.*
      from public.characters c
     where c.id = any(v_member_ids)
       and c.deleted_at is null
     order by c.id asc
  loop
    v_is_active := v_member.id = any(v_active_ids);
    v_member_share := case
      when v_is_active then greatest(0::bigint, coalesce((v_alloc_map->>v_member.id::text)::bigint, 0::bigint))
      else 0::bigint
    end;

    if v_sum_distributed + v_member_share > v_total_exp then
      v_member_share := greatest(0::bigint, v_total_exp - v_sum_distributed);
    end if;
    v_sum_distributed := v_sum_distributed + v_member_share;

    if v_member.id = v_caller.id then
      v_caller_share := v_member_share;
    end if;

    v_cur_level := least(60, greatest(1, coalesce(v_member.level, 1)))::smallint;
    v_cur_exp := case
      when v_cur_level >= 60 then 0::bigint
      else greatest(0::bigint, coalesce(v_member.exp, 0))
    end;
    v_new_level := v_cur_level;
    v_new_exp := v_cur_exp;
    v_is_clamped := false;

    if v_new_level >= 60 then
      v_new_level := 60;
      v_new_exp := 0;
      v_applied_exp := 0;
      v_is_clamped := true;
    elsif v_member_share <= 0 then
      v_applied_exp := 0;
    else
      v_need_to_cap := -v_cur_exp;
      v_new_exp := v_cur_exp + v_member_share;

      loop
        exit when v_new_level >= 60;
        v_needed := public.calc_level_exp_needed(v_new_level::integer);
        v_need_to_cap := v_need_to_cap + v_needed;
        exit when v_new_exp < v_needed;
        v_new_exp := v_new_exp - v_needed;
        v_new_level := (v_new_level + 1)::smallint;
      end loop;

      if v_new_level >= 60 then
        v_new_level := 60;
        v_new_exp := 0;
        v_is_clamped := true;
        v_applied_exp := greatest(0::bigint, least(v_member_share, v_need_to_cap));
      else
        v_applied_exp := v_member_share;
      end if;
    end if;

    select coalesce(sum(ci.enhance), 0)::int
      into v_enhance_sum
      from public.character_items ci
     where ci.character_id = v_member.id
       and ci.equipped = true;

    v_new_power := (v_new_level::int * 120) + (v_enhance_sum * 45);

    if v_new_level <> v_member.level or v_new_exp <> v_member.exp or v_new_power <> coalesce(v_member.power_score, 0) then
      update public.characters
         set level = v_new_level,
             exp = v_new_exp,
             power_score = v_new_power,
             updated_at = v_now
       where id = v_member.id;
    end if;

    if v_new_level > v_member.level then
      select * into v_st from public.calc_character_combat_stats(v_member.id);
      update public.characters
         set max_hp = greatest(1, coalesce(v_st.max_hp, 240)),
             hp = greatest(1, coalesce(v_st.max_hp, 240))
       where id = v_member.id;
    end if;

    v_distributions := v_distributions || jsonb_build_array(
      jsonb_build_object(
        'character_id', v_member.id,
        'name', v_member.name,
        'class_id', v_member.class_id,
        'active', v_is_active,
        'max_level_clamped', v_is_clamped,
        'before_level', v_cur_level,
        'before_exp', v_cur_exp,
        'gained_exp', v_applied_exp,
        'exp_share', v_member_share,
        'after_level', v_new_level,
        'after_exp', v_new_exp,
        'power_score', v_new_power
      )
    );
  end loop;

  v_response := jsonb_build_object(
    'ok', true,
    'party_id', v_party.id,
    'monster_id', v_clean_monster,
    'batch_key', v_batch_key,
    'duplicate_batch', false,
    'base_exp', p_base_exp,
    'member_count', v_member_count,
    'active_member_count', v_active_count,
    'bonus_pct', v_bonus_pct,
    'total_party_exp', v_total_exp,
    'total_distributed_exp', v_sum_distributed,
    'exp_per_member', v_caller_share,
    'distributions', v_distributions
  );

  if v_batch_key is not null then
    select coalesce(jsonb_agg(elem), '[]'::jsonb)
      into v_recent_batches
      from (
        select elem
          from jsonb_array_elements(
            v_recent_batches || jsonb_build_array(
              jsonb_build_object(
                'batch_key', v_batch_key,
                'actor_id', v_caller.id,
                'batch_seq', p_batch_seq,
                'settled_at', v_now,
                'response', v_response
              )
            )
          ) with ordinality as t(elem, ord)
         order by ord desc
         limit 32
      ) sub;
  end if;

  update public.parties
     set last_exp_batch_seq = coalesce(last_exp_batch_seq, 0) + 1,
         recent_exp_batches = v_recent_batches,
         updated_at = v_now
   where id = v_party.id;

  insert into public.audit_log (rpc_name, actor_character_id, payload, ok)
  values (
    'api_party_distribute_exp',
    v_caller.id,
    jsonb_build_object(
      'party_id', v_party.id,
      'monster_id', v_clean_monster,
      'batch_key', v_batch_key,
      'batch_seq', p_batch_seq,
      'base_exp', p_base_exp,
      'member_count', v_member_count,
      'active_member_count', v_active_count,
      'bonus_pct', v_bonus_pct,
      'total_party_exp', v_total_exp,
      'total_distributed_exp', v_sum_distributed,
      'exp_per_member', v_caller_share
    ),
    true
  );

  return v_response;
end;
$$;

-- ----------------------------------------------------------------------------
-- 4) 함수 실행 권한 정리 (PUBLIC 회수 -> 공개 RPC만 anon, authenticated 부여)
-- ----------------------------------------------------------------------------
revoke all on function public.api_health() from public;
revoke all on function public.api_party_distribute_exp(text, integer, text, text, uuid[], integer, jsonb, bigint) from public;

grant execute on function public.api_health() to anon, authenticated;
grant execute on function public.api_party_distribute_exp(text, integer, text, text, uuid[], integer, jsonb, bigint) to anon, authenticated;

-- ----------------------------------------------------------------------------
-- 5) PostgREST 스키마 캐시 즉시 리로드
-- ----------------------------------------------------------------------------
notify pgrst, 'reload schema';
