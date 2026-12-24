-- HFD Hero Banner Management (independent of AI Studio and other optional features).
--
-- Safe to run after:
--   202612010001_initial_hfd_schema.sql
--
-- Additive and idempotent:
-- - Creates public.hero_banners if it does not exist.
-- - Adds image metadata columns if upgrading an existing hero_banners table.
-- - Preserves all existing hero banner rows and data.
-- - Enforces unique display positions among active banners.
-- - Ensures the existing public hfd-product-media storage bucket exists.

begin;

create extension if not exists pgcrypto;

create table if not exists public.hero_banners (
  id uuid primary key default gen_random_uuid(),
  title text not null,
  eyebrow text,
  description text,
  button_label text,
  destination_url text,
  desktop_image_url text not null,
  desktop_image_width integer,
  desktop_image_height integer,
  desktop_image_size_bytes bigint,
  mobile_image_url text,
  mobile_image_width integer,
  mobile_image_height integer,
  mobile_image_size_bytes bigint,
  alt_text text,
  sort_order integer not null default 1,
  is_active boolean not null default true,
  starts_at timestamptz,
  ends_at timestamptz,
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint hero_banners_window_check
    check (ends_at is null or starts_at is null or ends_at > starts_at)
);

-- Additive upgrade for databases that created hero_banners before metadata columns existed.
alter table public.hero_banners add column if not exists desktop_image_width integer;
alter table public.hero_banners add column if not exists desktop_image_height integer;
alter table public.hero_banners add column if not exists desktop_image_size_bytes bigint;
alter table public.hero_banners add column if not exists mobile_image_width integer;
alter table public.hero_banners add column if not exists mobile_image_height integer;
alter table public.hero_banners add column if not exists mobile_image_size_bytes bigint;

-- Normalize legacy 0-based or duplicate active sort_order values safely while preserving order.
with ranked_active as (
  select
    id,
    row_number() over (order by sort_order asc, created_at asc, id asc) as next_pos
  from public.hero_banners
  where is_active = true
)
update public.hero_banners hb
set sort_order = ranked_active.next_pos
from ranked_active
where hb.id = ranked_active.id
  and (
    hb.sort_order is null
    or hb.sort_order < 1
    or exists (
      select 1
      from public.hero_banners dup
      where dup.is_active = true
        and dup.id <> hb.id
        and dup.sort_order = hb.sort_order
    )
  );

update public.hero_banners
set sort_order = 1
where sort_order is null or sort_order < 1;

alter table public.hero_banners
  alter column sort_order set default 1;

create index if not exists hero_banners_order_idx
  on public.hero_banners (sort_order, created_at);

create index if not exists hero_banners_active_idx
  on public.hero_banners (is_active)
  where is_active = true;

-- Prevent duplicate display positions among active banners.
create unique index if not exists hero_banners_active_position_key
  on public.hero_banners (sort_order)
  where is_active = true;

alter table public.hero_banners enable row level security;

-- Storefront visitors only see enabled banners within their scheduling window.
-- All admin mutations run through the authenticated admin API.
drop policy if exists "hero_banners_public_read" on public.hero_banners;
create policy "hero_banners_public_read" on public.hero_banners
  for select to anon, authenticated
  using (
    is_active = true
    and (starts_at is null or starts_at <= now())
    and (ends_at is null or ends_at >= now())
  );

drop policy if exists "hero_banners_admin_all" on public.hero_banners;
create policy "hero_banners_admin_all" on public.hero_banners
  for all to authenticated
  using (public.hfd_has_role(array['admin']))
  with check (public.hfd_has_role(array['admin']));

-- Ensure existing public media storage bucket exists (idempotent).
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('hfd-product-media', 'hfd-product-media', true, 10485760, array['image/jpeg','image/png','image/webp'])
on conflict (id) do nothing;

notify pgrst, 'reload schema';

commit;
