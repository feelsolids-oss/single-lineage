-- ============================================================================
-- 0004_rename_keys.sql
-- 발트라 연대기 세계관 전환을 위한 구버전 식별자 매핑 테이블 및 일괄 치환 마이그레이션
-- ============================================================================

create table if not exists public.legacy_key_map (
  domain text not null check (domain in ('map', 'item', 'monster', 'polymorph', 'npc')),
  old_key text not null,
  new_key text not null,
  created_at timestamptz not null default now(),
  primary key (domain, old_key)
);

revoke all on table public.legacy_key_map from public, anon, authenticated;
alter table public.legacy_key_map enable row level security;

insert into public.legacy_key_map (domain, old_key, new_key)
values
  -- map (2)
  ('map', 'village', 'whisper_isle'),
  ('map', 'forest',  'ash_forest'),

  -- item (12)
  ('item', 'wp_knight_3',   'sword_oath'),
  ('item', 'wp_dark_3',     'dual_obsidian'),
  ('item', 'wp_leg_knight', 'sword_judgment'),
  ('item', 'wp_leg_death',  'sword_hellfire'),
  ('item', 'wp_leg_elf',    'bow_abyss'),
  ('item', 'wp_leg_wiz',    'staff_ember'),
  ('item', 'wp_leg_dark',   'dual_thunder'),
  ('item', 'ar_helm_rare',  'helm_warden'),
  ('item', 'ar_plate_rare', 'armor_warden'),
  ('item', 'ar_helm_leg',   'helm_tomblord'),
  ('item', 'ar_armor_leg',  'armor_goldplate'),
  ('item', 'ar_sub_rare',   'cloak_ward'),

  -- monster (1)
  ('monster', 'hell_skeleton_lord', 'ember_tomb_lord'),

  -- polymorph (1)
  ('polymorph', 'death_lord', 'oblivion_knight'),

  -- npc (1)
  ('npc', 'npc_merchant', 'npc_dora')
on conflict (domain, old_key)
do update set new_key = excluded.new_key;

create or replace function public.migrate_legacy_keys()
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_maps int := 0;
  v_items int := 0;
begin
  update public.characters c
     set last_map = m.new_key,
         updated_at = now()
    from public.legacy_key_map m
   where m.domain = 'map'
     and c.last_map = m.old_key;
  get diagnostics v_maps = row_count;

  update public.character_items ci
     set item_id = m.new_key
    from public.legacy_key_map m
   where m.domain = 'item'
     and ci.item_id = m.old_key;
  get diagnostics v_items = row_count;

  return jsonb_build_object(
    'ok', true,
    'updated_maps', v_maps,
    'updated_items', v_items
  );
end;
$$;

revoke all on function public.migrate_legacy_keys() from public, anon, authenticated;

alter table public.characters alter column last_map set default 'whisper_isle';

select public.migrate_legacy_keys();
