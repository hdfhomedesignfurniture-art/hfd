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

alter table public.designer_projects add column if not exists id uuid default gen_random_uuid();
alter table public.designer_projects add column if not exists user_id uuid references public.profiles(id) on delete cascade;
alter table public.designer_projects add column if not exists name text default 'Untitled space';
alter table public.designer_projects add column if not exists workflow text;
alter table public.designer_projects add column if not exists status text default 'active';
alter table public.designer_projects add column if not exists metadata jsonb not null default '{}'::jsonb;
alter table public.designer_projects add column if not exists created_at timestamptz not null default now();
alter table public.designer_projects add column if not exists updated_at timestamptz not null default now();

alter table public.designer_assets add column if not exists id uuid default gen_random_uuid();
alter table public.designer_assets add column if not exists project_id uuid references public.designer_projects(id) on delete cascade;
alter table public.designer_assets add column if not exists user_id uuid references public.profiles(id) on delete cascade;
alter table public.designer_assets add column if not exists kind text;
alter table public.designer_assets add column if not exists storage_bucket text default 'hfd-ai-private';
alter table public.designer_assets add column if not exists storage_path text;
alter table public.designer_assets add column if not exists mime_type text;
alter table public.designer_assets add column if not exists size_bytes bigint default 0;
alter table public.designer_assets add column if not exists sha256 text;
alter table public.designer_assets add column if not exists metadata jsonb not null default '{}'::jsonb;
alter table public.designer_assets add column if not exists created_at timestamptz not null default now();

alter table public.designer_rooms add column if not exists id uuid default gen_random_uuid();
alter table public.designer_rooms add column if not exists project_id uuid references public.designer_projects(id) on delete cascade;
alter table public.designer_rooms add column if not exists user_id uuid references public.profiles(id) on delete cascade;
alter table public.designer_rooms add column if not exists name text default 'Room';
alter table public.designer_rooms add column if not exists room_type text default 'Other';
alter table public.designer_rooms add column if not exists polygon jsonb not null default '[]'::jsonb;
alter table public.designer_rooms add column if not exists measurements jsonb not null default '{}'::jsonb;
alter table public.designer_rooms add column if not exists confidence numeric(5,4) not null default 0;
alter table public.designer_rooms add column if not exists metadata jsonb not null default '{}'::jsonb;
alter table public.designer_rooms add column if not exists created_at timestamptz not null default now();
alter table public.designer_rooms add column if not exists updated_at timestamptz not null default now();

alter table public.designer_generations add column if not exists id uuid default gen_random_uuid();
alter table public.designer_generations add column if not exists project_id uuid references public.designer_projects(id) on delete cascade;
alter table public.designer_generations add column if not exists room_id uuid references public.designer_rooms(id) on delete set null;
alter table public.designer_generations add column if not exists user_id uuid references public.profiles(id) on delete cascade;
alter table public.designer_generations add column if not exists status text default 'queued';
alter table public.designer_generations add column if not exists configuration jsonb not null default '{}'::jsonb;
alter table public.designer_generations add column if not exists source_asset_id uuid references public.designer_assets(id) on delete set null;
alter table public.designer_generations add column if not exists preview_asset_id uuid references public.designer_assets(id) on delete set null;
alter table public.designer_generations add column if not exists master_asset_id uuid references public.designer_assets(id) on delete set null;
alter table public.designer_generations add column if not exists provider text;
alter table public.designer_generations add column if not exists model text;
alter table public.designer_generations add column if not exists error_message text;
alter table public.designer_generations add column if not exists created_at timestamptz not null default now();
alter table public.designer_generations add column if not exists updated_at timestamptz not null default now();

alter table public.designer_access_records add column if not exists id uuid default gen_random_uuid();
alter table public.designer_access_records add column if not exists generation_id uuid references public.designer_generations(id) on delete cascade;
alter table public.designer_access_records add column if not exists user_id uuid references public.profiles(id) on delete cascade;
alter table public.designer_access_records add column if not exists access_kind text;
alter table public.designer_access_records add column if not exists entitlement text;
alter table public.designer_access_records add column if not exists granted boolean not null default false;
alter table public.designer_access_records add column if not exists metadata jsonb not null default '{}'::jsonb;
alter table public.designer_access_records add column if not exists created_at timestamptz not null default now();

alter table public.designer_subscriptions add column if not exists user_id uuid references public.profiles(id) on delete cascade;
alter table public.designer_subscriptions add column if not exists plan text default 'free';
alter table public.designer_subscriptions add column if not exists status text default 'inactive';
alter table public.designer_subscriptions add column if not exists expires_at timestamptz;
alter table public.designer_subscriptions add column if not exists provider text;
alter table public.designer_subscriptions add column if not exists provider_subscription_id text;
alter table public.designer_subscriptions add column if not exists metadata jsonb not null default '{}'::jsonb;
alter table public.designer_subscriptions add column if not exists updated_at timestamptz not null default now();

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

do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'designer_projects' and policyname = 'designer_projects_owner_all') then
    create policy "designer_projects_owner_all" on public.designer_projects
      for all to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'designer_assets' and policyname = 'designer_assets_owner_all') then
    create policy "designer_assets_owner_all" on public.designer_assets
      for all to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'designer_rooms' and policyname = 'designer_rooms_owner_all') then
    create policy "designer_rooms_owner_all" on public.designer_rooms
      for all to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'designer_generations' and policyname = 'designer_generations_owner_all') then
    create policy "designer_generations_owner_all" on public.designer_generations
      for all to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'designer_access_records' and policyname = 'designer_access_records_owner_all') then
    create policy "designer_access_records_owner_all" on public.designer_access_records
      for all to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'designer_subscriptions' and policyname = 'designer_subscriptions_owner_select') then
    create policy "designer_subscriptions_owner_select" on public.designer_subscriptions
      for select to authenticated using (user_id = auth.uid());
  end if;
end
$$;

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
