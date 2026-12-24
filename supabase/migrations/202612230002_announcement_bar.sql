begin;

create extension if not exists pgcrypto;

create table if not exists public.announcement_bar_items (
  id uuid primary key default gen_random_uuid(),
  text text not null default '',
  language text not null default 'en' check (language in ('en', 'ar')),
  is_active boolean not null default true,
  display_order integer not null default 1 check (display_order > 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.announcement_bar_settings (
  id boolean primary key default true check (id),
  duration_seconds integer not null default 54 check (duration_seconds between 20 and 120),
  direction text not null default 'left' check (direction in ('left', 'right')),
  is_animated boolean not null default true,
  pause_on_hover boolean not null default true,
  updated_by uuid references public.profiles(id) on delete set null,
  updated_at timestamptz not null default now()
);

create index if not exists announcement_bar_items_order_idx
  on public.announcement_bar_items (display_order, created_at);

-- Preserve the existing storefront announcement by migrating each phrase as
-- its own editable record. Do not overwrite any announcements on later runs.
insert into public.announcement_bar_items (text, language, is_active, display_order)
select seed.text, 'en', true, seed.display_order
from (values
  ('Thoughtful design', 1),
  ('Made for living', 2),
  ('Complimentary delivery on orders over EGP 25,000', 3)
) as seed(text, display_order)
where not exists (select 1 from public.announcement_bar_items);

insert into public.announcement_bar_settings (id)
values (true)
on conflict (id) do nothing;

alter table public.announcement_bar_items enable row level security;
alter table public.announcement_bar_settings enable row level security;

drop policy if exists "announcement_bar_public_read" on public.announcement_bar_items;
create policy "announcement_bar_public_read" on public.announcement_bar_items
  for select to anon, authenticated
  using (is_active = true);

drop policy if exists "announcement_bar_admin_all" on public.announcement_bar_items;
create policy "announcement_bar_admin_all" on public.announcement_bar_items
  for all to authenticated
  using (public.hfd_has_role(array['admin']))
  with check (public.hfd_has_role(array['admin']));

drop policy if exists "announcement_bar_settings_public_read" on public.announcement_bar_settings;
create policy "announcement_bar_settings_public_read" on public.announcement_bar_settings
  for select to anon, authenticated
  using (true);

drop policy if exists "announcement_bar_settings_admin_all" on public.announcement_bar_settings;
create policy "announcement_bar_settings_admin_all" on public.announcement_bar_settings
  for all to authenticated
  using (public.hfd_has_role(array['admin']))
  with check (public.hfd_has_role(array['admin']));

create or replace function public.admin_save_announcement_bar(
  p_announcements jsonb,
  p_settings jsonb,
  p_updated_by uuid,
  p_deleted_ids uuid[]
)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if jsonb_typeof(p_announcements) is distinct from 'array' then
    raise exception 'Announcements must be an array.';
  end if;

  if p_deleted_ids is null then
    raise exception 'Deleted announcement IDs must be provided explicitly.';
  end if;

  if exists (
    select 1
    from jsonb_to_recordset(p_announcements) as entry(id uuid)
    where entry.id = any(p_deleted_ids)
  ) then
    raise exception 'An announcement cannot be both saved and deleted.';
  end if;

  delete from public.announcement_bar_items
  where id = any(p_deleted_ids);

  insert into public.announcement_bar_items (id, text, language, is_active, display_order, updated_at)
  select entry.id, entry.text, entry.language, entry.is_active, entry.display_order, now()
  from jsonb_to_recordset(p_announcements) as entry(
    id uuid,
    text text,
    language text,
    is_active boolean,
    display_order integer
  )
  on conflict (id) do update set
    text = excluded.text,
    language = excluded.language,
    is_active = excluded.is_active,
    display_order = excluded.display_order,
    updated_at = excluded.updated_at;

  insert into public.announcement_bar_settings (
    id, duration_seconds, direction, is_animated, pause_on_hover, updated_by, updated_at
  )
  values (
    true,
    (p_settings->>'duration_seconds')::integer,
    p_settings->>'direction',
    (p_settings->>'is_animated')::boolean,
    (p_settings->>'pause_on_hover')::boolean,
    p_updated_by,
    now()
  )
  on conflict (id) do update set
    duration_seconds = excluded.duration_seconds,
    direction = excluded.direction,
    is_animated = excluded.is_animated,
    pause_on_hover = excluded.pause_on_hover,
    updated_by = excluded.updated_by,
    updated_at = excluded.updated_at;
end;
$$;

revoke all on function public.admin_save_announcement_bar(jsonb, jsonb, uuid, uuid[]) from public, anon, authenticated;
grant execute on function public.admin_save_announcement_bar(jsonb, jsonb, uuid, uuid[]) to service_role;

notify pgrst, 'reload schema';

commit;
