-- Additive project and room records for the HFD AI Architect.

begin;

create extension if not exists pgcrypto;

create table if not exists public.ai_projects (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  project_type text not null default 'residential' check (project_type in ('residential','commercial')),
  name text not null check (length(btrim(name)) between 1 and 120),
  description text not null default '' check (length(description) <= 1000),
  status text not null default 'active' check (status in ('active','archived')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, user_id)
);

create table if not exists public.ai_project_rooms (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null,
  user_id uuid not null references public.profiles(id) on delete cascade,
  name text not null check (length(btrim(name)) between 1 and 100),
  room_type text not null default 'Other' check (length(room_type) between 1 and 80),
  status text not null default 'active' check (status in ('active','archived')),
  room_spec jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (project_id, user_id)
    references public.ai_projects(id, user_id) on delete cascade
);

create index if not exists ai_projects_user_updated_idx
  on public.ai_projects (user_id, updated_at desc);
create index if not exists ai_project_rooms_owner_project_idx
  on public.ai_project_rooms (user_id, project_id, created_at);

create or replace function public.hfd_ai_projects_touch_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists ai_projects_touch_updated_at on public.ai_projects;
create trigger ai_projects_touch_updated_at
before update on public.ai_projects
for each row execute function public.hfd_ai_projects_touch_updated_at();

drop trigger if exists ai_project_rooms_touch_updated_at on public.ai_project_rooms;
create trigger ai_project_rooms_touch_updated_at
before update on public.ai_project_rooms
for each row execute function public.hfd_ai_projects_touch_updated_at();

alter table public.ai_projects enable row level security;
alter table public.ai_project_rooms enable row level security;

drop policy if exists "ai_projects_owner_all" on public.ai_projects;
create policy "ai_projects_owner_all" on public.ai_projects
  for all to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

drop policy if exists "ai_project_rooms_owner_all" on public.ai_project_rooms;
create policy "ai_project_rooms_owner_all" on public.ai_project_rooms
  for all to authenticated
  using (user_id = auth.uid())
  with check (
    user_id = auth.uid()
    and exists (
      select 1 from public.ai_projects p
      where p.id = project_id and p.user_id = auth.uid()
    )
  );

revoke all on public.ai_projects from anon, authenticated;
revoke all on public.ai_project_rooms from anon, authenticated;
grant select, insert, update on public.ai_projects to authenticated;
grant select, insert, update on public.ai_project_rooms to authenticated;
grant all on public.ai_projects to service_role;
grant all on public.ai_project_rooms to service_role;

commit;
