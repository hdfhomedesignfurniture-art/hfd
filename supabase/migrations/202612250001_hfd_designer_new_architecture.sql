-- Independent HFD Designer architecture. No legacy ai_* Designer tables are used.

begin;

create table if not exists public.designer_projects (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  name text not null default 'Untitled space',
  workflow text not null check (workflow in ('photo','floor-plan')),
  status text not null default 'active' check (status in ('active','archived')),
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.designer_assets (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.designer_projects(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  kind text not null check (kind in ('source','preview','master','floor-plan')),
  storage_bucket text not null default 'hfd-ai-private',
  storage_path text not null,
  mime_type text not null,
  size_bytes bigint not null check (size_bytes >= 0),
  sha256 text,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create table if not exists public.designer_rooms (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.designer_projects(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  name text not null default 'Room',
  room_type text not null default 'Other',
  polygon jsonb not null default '[]'::jsonb,
  measurements jsonb not null default '{}'::jsonb,
  confidence numeric(5,4) not null default 0,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.designer_generations (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.designer_projects(id) on delete cascade,
  room_id uuid references public.designer_rooms(id) on delete set null,
  user_id uuid not null references public.profiles(id) on delete cascade,
  status text not null default 'queued' check (status in ('queued','processing','completed','failed','cancelled')),
  configuration jsonb not null default '{}'::jsonb,
  source_asset_id uuid references public.designer_assets(id) on delete set null,
  preview_asset_id uuid references public.designer_assets(id) on delete set null,
  master_asset_id uuid references public.designer_assets(id) on delete set null,
  provider text,
  model text,
  error_message text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.designer_access_records (
  id uuid primary key default gen_random_uuid(),
  generation_id uuid not null references public.designer_generations(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  access_kind text not null check (access_kind in ('preview','download')),
  entitlement text not null check (entitlement in ('free','premium')),
  granted boolean not null default false,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create table if not exists public.designer_subscriptions (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  plan text not null default 'free' check (plan in ('free','premium')),
  status text not null default 'inactive' check (status in ('inactive','active','cancelled','expired')),
  expires_at timestamptz,
  provider text,
  provider_subscription_id text,
  metadata jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

create index if not exists designer_projects_owner_idx
  on public.designer_projects (user_id, created_at desc);
create index if not exists designer_assets_project_idx
  on public.designer_assets (project_id, kind, created_at desc);
create index if not exists designer_rooms_project_idx
  on public.designer_rooms (project_id, created_at);
create index if not exists designer_generations_owner_idx
  on public.designer_generations (user_id, created_at desc);
create index if not exists designer_access_generation_idx
  on public.designer_access_records (generation_id, created_at desc);

alter table public.designer_projects enable row level security;
alter table public.designer_assets enable row level security;
alter table public.designer_rooms enable row level security;
alter table public.designer_generations enable row level security;
alter table public.designer_access_records enable row level security;
alter table public.designer_subscriptions enable row level security;

drop policy if exists "designer_projects_owner_all" on public.designer_projects;
create policy "designer_projects_owner_all" on public.designer_projects
  for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());

drop policy if exists "designer_assets_owner_all" on public.designer_assets;
create policy "designer_assets_owner_all" on public.designer_assets
  for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());

drop policy if exists "designer_rooms_owner_all" on public.designer_rooms;
create policy "designer_rooms_owner_all" on public.designer_rooms
  for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());

drop policy if exists "designer_generations_owner_all" on public.designer_generations;
create policy "designer_generations_owner_all" on public.designer_generations
  for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());

drop policy if exists "designer_access_records_owner_all" on public.designer_access_records;
create policy "designer_access_records_owner_all" on public.designer_access_records
  for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());

drop policy if exists "designer_subscriptions_owner_select" on public.designer_subscriptions;
create policy "designer_subscriptions_owner_select" on public.designer_subscriptions
  for select to authenticated using (user_id = auth.uid());

grant select, insert, update, delete on public.designer_projects to authenticated;
grant select, insert, update, delete on public.designer_assets to authenticated;
grant select, insert, update, delete on public.designer_rooms to authenticated;
grant select, insert, update, delete on public.designer_generations to authenticated;
grant select, insert, update, delete on public.designer_access_records to authenticated;
grant select on public.designer_subscriptions to authenticated;
grant all on public.designer_projects to service_role;
grant all on public.designer_assets to service_role;
grant all on public.designer_rooms to service_role;
grant all on public.designer_generations to service_role;
grant all on public.designer_access_records to service_role;
grant all on public.designer_subscriptions to service_role;

commit;
