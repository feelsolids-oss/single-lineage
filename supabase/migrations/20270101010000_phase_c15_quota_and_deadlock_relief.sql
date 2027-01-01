-- ============================================================================
-- 20270101010000_phase_c15_quota_and_deadlock_relief.sql
-- Phase C15: 20인 상시 사냥 DB 락 경합·데드락(40P01)·타임아웃(57014) 근본 해소
--   1) api_party_get_state: 읽기 전용 조회로 전환
--      - 기존에는 매 호출(api_social_snapshot 포함)마다 public.sessions 및 public.characters에
--        무조건 UPDATE last_seen_at을 수행하여 api_save_progress / api_party_distribute_exp와
--        행 잠금 경합(40P01 deadlock detected) 및 statement timeout(57014)을 유발함.
--      - 세션 활성 갱신은 이미 25초 주기 api_session_heartbeat(20초 쓰기 생략 가드 포함)가
--        전담하므로 조회 RPC는 순수 SELECT만 수행하도록 정리한다.
--   2) api_alignment_get: 선조회(SELECT) 우선 패턴으로 전환
--      - 기존에는 매 호출마다 INSERT ... ON CONFLICT DO NOTHING을 실행해 alignments/characters
--        FK ShareLock 경합을 유발했음. 기존 행이 존재하면 쓰기 없이 즉시 반환하고,
--        최초 미생성 캐릭터에 한해서만 1회 INSERT한다.
--   3) api_health: Phase C15 스키마 버전 및 social_snapshot_readonly 메타 추가
--
-- [공유 Supabase 불가침 및 멱등성 선언]
-- - 타 앱 보호 테이블 8종은 조회·수정·삭제·권한 변경을 일절 수행하지 않는다.
-- - 모든 함수는 CREATE OR REPLACE FUNCTION + SET search_path = public, extensions 명시.
-- - 신규 테이블 생성 0건.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1) api_health: Phase C15 스키마 버전 및 읽기 전용 소셜 스냅샷 메타 노출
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
    'schema_version', '20270101010000_phase_c15_quota_and_deadlock_relief',
    'max_players', 20,
    'active_session_ttl_sec', 90,
    'heartbeat_interval_sec', 25,
    'social_snapshot_readonly', true,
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
-- 2) api_party_get_state: 순수 읽기 전용 (sessions/characters 쓰기 잠금 제거)
-- ----------------------------------------------------------------------------
create or replace function public.api_party_get_state(p_session_token text)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_token text := trim(coalesce(p_session_token, ''));
  v_token_hash text;
  v_now timestamptz := now();
  v_caller record;
  v_party record;
  v_party_json jsonb := null;
  v_members_json jsonb := '[]'::jsonb;
  v_invites_json jsonb := '[]'::jsonb;
  v_member_count int := 0;
begin
  if v_token = '' then
    return jsonb_build_object('ok', false, 'code', 'INVALID_SESSION', 'error', 'Invalid or expired session token');
  end if;

  v_token_hash := encode(extensions.digest(convert_to(v_token, 'UTF8'), 'sha256'), 'hex');

  select c.id, c.room_code, c.name, c.class_id, c.level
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

  select p.id, p.room_id, p.room_code, p.status, p.leader_character_id, p.max_members, p.created_at, p.updated_at
    into v_party
    from public.party_members pm
    join public.parties p on p.id = pm.party_id
   where pm.character_id = v_caller.id
     and pm.status = 'joined'
     and p.status = 'active'
   limit 1;

  if found then
    select coalesce(
             jsonb_agg(
               jsonb_build_object(
                 'character_id', c.id,
                 'name', c.name,
                 'class_id', c.class_id,
                 'level', c.level,
                 'is_leader', (c.id = v_party.leader_character_id),
                 'status', pm.status,
                 'joined_at', pm.joined_at
               )
               order by (c.id = v_party.leader_character_id) desc, pm.joined_at asc, c.id asc
             ),
             '[]'::jsonb
           ),
           count(*)::int
      into v_members_json, v_member_count
      from public.party_members pm
      join public.characters c on c.id = pm.character_id
     where pm.party_id = v_party.id
       and pm.status = 'joined'
       and c.deleted_at is null;

    v_party_json := jsonb_build_object(
      'id', v_party.id,
      'room_id', v_party.room_id,
      'room_code', v_party.room_code,
      'status', v_party.status,
      'leader_character_id', v_party.leader_character_id,
      'max_members', v_party.max_members,
      'member_count', v_member_count,
      'created_at', v_party.created_at,
      'updated_at', v_party.updated_at
    );
  end if;

  select coalesce(
           jsonb_agg(
             jsonb_build_object(
               'party_id', p.id,
               'room_id', p.room_id,
               'room_code', p.room_code,
               'leader_character_id', p.leader_character_id,
               'leader_name', coalesce(ldr.name, ''),
               'invited_by', pm.invited_by,
               'invited_by_name', coalesce(inv.name, ldr.name, ''),
               'member_count', (
                 select count(*)::int
                   from public.party_members pm2
                  where pm2.party_id = p.id
                    and pm2.status = 'joined'
               ),
               'max_members', p.max_members,
               'invited_at', pm.updated_at
             )
             order by pm.updated_at desc
           ),
           '[]'::jsonb
         )
    into v_invites_json
    from public.party_members pm
    join public.parties p on p.id = pm.party_id
    left join public.characters ldr on ldr.id = p.leader_character_id
    left join public.characters inv on inv.id = pm.invited_by
   where pm.character_id = v_caller.id
     and pm.status = 'invited'
     and p.status = 'active';

  return jsonb_build_object(
    'ok', true,
    'character_id', v_caller.id,
    'party', v_party_json,
    'members', v_members_json,
    'invites', v_invites_json
  );
end;
$$;

-- ----------------------------------------------------------------------------
-- 3) api_alignment_get: 선조회(SELECT) 우선 -> 기존 행 존재 시 쓰기 잠금 0건
-- ----------------------------------------------------------------------------
create or replace function public.api_alignment_get(
  p_session_token text,
  p_target_character_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_token text := trim(coalesce(p_session_token, ''));
  v_token_hash text;
  v_caller record;
  v_target_id uuid;
  v_align public.alignments%rowtype;
  v_score integer := 500;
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

  select *
    into v_align
    from public.alignments a
   where a.character_id = v_target_id
   limit 1;

  if not found then
    insert into public.alignments (character_id, value, alignment_score, pk_count, lawful_kills)
    values (v_target_id, 500, 500, 0, 0)
    on conflict (character_id) do nothing;

    select *
      into v_align
      from public.alignments a
     where a.character_id = v_target_id
     limit 1;
  end if;

  v_score := least(1000, greatest(0, coalesce(v_align.alignment_score, v_align.value, 500)));

  return jsonb_build_object(
    'ok', true,
    'character_id', v_target_id,
    'alignment_score', v_score,
    'tier', public.get_alignment_tier(v_score),
    'grade', public.get_alignment_grade5(v_score),
    'grade_label', public.get_alignment_grade_label(v_score),
    'pk_count', coalesce(v_align.pk_count, 0),
    'lawful_kills', coalesce(v_align.lawful_kills, 0),
    'last_pvp_at', v_align.last_pvp_at,
    'updated_at', v_align.updated_at
  );
end;
$$;

-- ----------------------------------------------------------------------------
-- 4) 실행 권한 명시적 재정비 및 PostgREST 스키마 리로드
-- ----------------------------------------------------------------------------
revoke all on function public.api_health() from public;
revoke all on function public.api_party_get_state(text) from public;
revoke all on function public.api_alignment_get(text, uuid) from public;

grant execute on function public.api_health() to anon, authenticated;
grant execute on function public.api_party_get_state(text) to anon, authenticated;
grant execute on function public.api_alignment_get(text, uuid) to anon, authenticated;

notify pgrst, 'reload schema';
