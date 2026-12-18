-- ============================================================================
-- 0001_schema_v2.sql
-- 크로니클 오브 아덴 v2 정규화 스키마 (16개 테이블, 인덱스·제약, 테이블 한정 권한 회수 및 RLS 활성화)
-- 주의: GOWON 공유 프로젝트 내 타 앱 테이블(8종) 및 기존 v1 테이블(2종)은 절대 건드리지 않음
-- ============================================================================

create extension if not exists pgcrypto with schema extensions;

-- 1) accounts
create table if not exists public.accounts (
  id uuid primary key default gen_random_uuid(),
  anon_id text not null unique,
  created_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now()
);

-- 2) characters
create table if not exists public.characters (
  id uuid primary key default gen_random_uuid(),
  account_id uuid references public.accounts(id),
  room_code text not null,
  name text not null,
  class_id text not null check (class_id in ('knight', 'elf', 'wizard', 'dark')),
  level smallint not null default 1 check (level between 1 and 40),
  exp bigint not null default 0 check (exp >= 0),
  cur bigint not null default 5000 check (cur >= 0),
  warehouse_cur bigint not null default 0 check (warehouse_cur >= 0),
  stat_points smallint not null default 0 check (stat_points >= 0),
  last_map text not null default 'village',
  last_x int not null default 13,
  last_y int not null default 15,
  power_score int not null default 120,
  client_prefs jsonb not null default '{}'::jsonb,
  pin_hash text not null,
  failed_attempts smallint not null default 0,
  locked_until timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz
);

create unique index if not exists uq_characters_room_lower_name
  on public.characters (room_code, lower(name))
  where deleted_at is null;

create index if not exists idx_characters_room_power
  on public.characters (room_code, power_score desc);

create index if not exists idx_characters_account_id
  on public.characters (account_id);

-- 3) character_items
-- bag_slot 0..99는 인벤토리 가방, 100..199는 개인 창고 슬롯
create table if not exists public.character_items (
  id bigserial primary key,
  character_id uuid not null references public.characters(id) on delete cascade,
  item_id text not null,
  enhance smallint not null default 0 check (enhance >= 0),
  qty int not null default 1 check (qty > 0),
  bag_slot smallint, -- bag_slot 0..99는 인벤토리 가방, 100..199는 개인 창고 슬롯
  equip_slot text check (equip_slot in ('weapon', 'helm', 'armor', 'sub')),
  equipped boolean not null default false,
  durability smallint not null default 100,
  bound boolean not null default false,
  created_at timestamptz not null default now()
);

comment on column public.character_items.bag_slot is 'bag_slot 0..99는 인벤토리 가방, 100..199는 개인 창고 슬롯';

create index if not exists idx_character_items_char_bag
  on public.character_items (character_id, bag_slot);

create unique index if not exists uq_character_items_equipped_slot
  on public.character_items (character_id, equip_slot)
  where equipped = true;

-- 4) sessions
create table if not exists public.sessions (
  token_hash text primary key,
  character_id uuid not null references public.characters(id) on delete cascade,
  issued_at timestamptz not null default now(),
  expires_at timestamptz not null,
  ip_hint text
);

create index if not exists idx_sessions_character_id
  on public.sessions (character_id);

-- 5) chat_logs
create table if not exists public.chat_logs (
  id bigserial primary key,
  room_code text not null,
  channel text not null default 'room',
  character_id uuid references public.characters(id) on delete set null,
  name_snapshot text not null,
  message text not null,
  created_at timestamptz not null default now()
);

create index if not exists idx_chat_logs_room_created
  on public.chat_logs (room_code, created_at desc);

-- 6) notices
create table if not exists public.notices (
  id bigserial primary key,
  room_code text not null,
  character_id uuid references public.characters(id) on delete set null,
  name_snapshot text not null,
  tone text not null default 'gold' check (tone in ('gold', 'red')),
  message text not null,
  created_at timestamptz not null default now()
);

create index if not exists idx_notices_room_created
  on public.notices (room_code, created_at desc);

create index if not exists idx_notices_character_created
  on public.notices (character_id, created_at desc);

-- 7) guilds
create table if not exists public.guilds (
  id uuid primary key default gen_random_uuid(),
  room_code text not null,
  name text not null,
  master_character_id uuid references public.characters(id),
  level smallint not null default 1,
  vault_cur bigint not null default 0 check (vault_cur >= 0),
  created_at timestamptz not null default now()
);

create unique index if not exists uq_guilds_room_lower_name
  on public.guilds (room_code, lower(name));

-- 8) guild_members
create table if not exists public.guild_members (
  guild_id uuid not null references public.guilds(id) on delete cascade,
  character_id uuid not null references public.characters(id) on delete cascade,
  rank text not null default 'member' check (rank in ('master', 'officer', 'member')),
  joined_at timestamptz not null default now(),
  primary key (guild_id, character_id)
);

create index if not exists idx_guild_members_character_id
  on public.guild_members (character_id);

-- 9) parties
create table if not exists public.parties (
  id uuid primary key default gen_random_uuid(),
  room_code text not null,
  leader_character_id uuid references public.characters(id),
  created_at timestamptz not null default now(),
  dissolved_at timestamptz
);

create index if not exists idx_parties_room_code
  on public.parties (room_code);

-- 10) party_members
create table if not exists public.party_members (
  party_id uuid not null references public.parties(id) on delete cascade,
  character_id uuid not null references public.characters(id) on delete cascade,
  joined_at timestamptz not null default now(),
  primary key (party_id, character_id),
  unique (character_id)
);

-- 11) trades
create table if not exists public.trades (
  id uuid primary key default gen_random_uuid(),
  room_code text not null,
  a_character_id uuid not null references public.characters(id),
  b_character_id uuid not null references public.characters(id),
  status text not null default 'open' check (status in ('open', 'locked', 'done', 'cancelled')),
  created_at timestamptz not null default now(),
  closed_at timestamptz
);

create index if not exists idx_trades_room_status
  on public.trades (room_code, status);

-- 12) trade_items
create table if not exists public.trade_items (
  id bigserial primary key,
  trade_id uuid not null references public.trades(id) on delete cascade,
  from_character_id uuid not null references public.characters(id),
  item_row_id bigint references public.character_items(id),
  qty int not null default 1,
  cur_amount bigint not null default 0,
  unique (trade_id, item_row_id)
);

create index if not exists idx_trade_items_trade_id
  on public.trade_items (trade_id);

-- 13) mails
create table if not exists public.mails (
  id uuid primary key default gen_random_uuid(),
  room_code text not null,
  from_character_id uuid references public.characters(id),
  to_character_id uuid not null references public.characters(id),
  subject text not null,
  body text not null default '',
  cur_amount bigint not null default 0 check (cur_amount >= 0),
  claimed_at timestamptz,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default (now() + interval '14 days')
);

create index if not exists idx_mails_to_claimed
  on public.mails (to_character_id, claimed_at);

-- 14) mail_items
create table if not exists public.mail_items (
  id bigserial primary key,
  mail_id uuid not null references public.mails(id) on delete cascade,
  item_row_id bigint not null references public.character_items(id),
  unique (mail_id, item_row_id)
);

create index if not exists idx_mail_items_mail_id
  on public.mail_items (mail_id);

-- 15) alignments
create table if not exists public.alignments (
  character_id uuid primary key references public.characters(id) on delete cascade,
  value int not null default 500 check (value between 0 and 1000),
  updated_at timestamptz not null default now()
);

-- 16) audit_log
create table if not exists public.audit_log (
  id bigserial primary key,
  rpc_name text not null,
  actor_character_id uuid,
  payload jsonb not null default '{}'::jsonb,
  ok boolean not null default true,
  created_at timestamptz not null default now()
);

create index if not exists idx_audit_log_actor_created
  on public.audit_log (actor_character_id, created_at desc);

-- ============================================================================
-- 신규 v2 16개 테이블 및 6개 시퀀스만 명시적으로 권한 회수 (타 앱 공유 테이블 절대 변경 금지)
-- ============================================================================
revoke all on table
  public.accounts,
  public.characters,
  public.character_items,
  public.sessions,
  public.chat_logs,
  public.notices,
  public.guilds,
  public.guild_members,
  public.parties,
  public.party_members,
  public.trades,
  public.trade_items,
  public.mails,
  public.mail_items,
  public.alignments,
  public.audit_log
from public, anon, authenticated;

revoke all on sequence
  public.character_items_id_seq,
  public.chat_logs_id_seq,
  public.notices_id_seq,
  public.trade_items_id_seq,
  public.mail_items_id_seq,
  public.audit_log_id_seq
from public, anon, authenticated;

-- ============================================================================
-- 신규 v2 16개 테이블 RLS 전면 활성화 (정책 0개 유지 -> 직접 REST 조회 전면 차단)
-- ============================================================================
alter table public.accounts enable row level security;
alter table public.characters enable row level security;
alter table public.character_items enable row level security;
alter table public.sessions enable row level security;
alter table public.chat_logs enable row level security;
alter table public.notices enable row level security;
alter table public.guilds enable row level security;
alter table public.guild_members enable row level security;
alter table public.parties enable row level security;
alter table public.party_members enable row level security;
alter table public.trades enable row level security;
alter table public.trade_items enable row level security;
alter table public.mails enable row level security;
alter table public.mail_items enable row level security;
alter table public.alignments enable row level security;
alter table public.audit_log enable row level security;
