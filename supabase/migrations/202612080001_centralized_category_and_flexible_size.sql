-- HFD centralized category read model and flexible product measurements.
-- Safe to run after:
--   202612010001_initial_hfd_schema.sql
--   202612020001_storefront_admin.sql
--   202612030001_production_readiness.sql
--   202612050001_database_driven_upgrade.sql
--   202612060001_account_addresses_skus.sql
--   202612070001_shop_by_items_hierarchy.sql
--
-- The migration is additive and idempotent. It never deletes or resets a
-- product, customer, order, category, or subcategory.
--
-- Why a second category table?
--   The existing public.categories/public.subcategories tables are the
--   normalised storage used by product foreign keys. The single public.category
--   table below is the stable, denormalised read model requested by the
--   storefront and admin forms: one row per category, the category_name, and
--   ten subcategory fields. Triggers keep it in sync with the normalised rows,
--   so there is exactly one source of truth for every screen.

begin;

create extension if not exists pgcrypto;

-- ---------------------------------------------------------------------------
-- 1. Flexible product size text
-- ---------------------------------------------------------------------------
-- Size is human text, not just a number: "180 cm", "180 x 90 cm",
-- "King Size", "200 x 160 x 75 cm" all need to be stored unchanged.
alter table public.products add column if not exists size_text text;
alter table public.order_items add column if not exists size_text text;

-- Backfill the new text from the legacy numeric value + unit without changing
-- any existing measurement.
update public.products
set size_text = nullif(concat_ws(' ',
  case
    when size_value is null then null
    else nullif(trim(trailing '.' from trim(trailing '0' from size_value::text)), '')
  end,
  nullif(btrim(size_unit), '')
), '')
where size_text is null or btrim(size_text) = '';

-- ---------------------------------------------------------------------------
-- 2. Centralised public.category read model
-- ---------------------------------------------------------------------------
create table if not exists public.category (
  id uuid primary key references public.categories(id) on delete cascade,
  category_name text not null,
  slug text not null,
  subcategory_1 text,
  subcategory_2 text,
  subcategory_3 text,
  subcategory_4 text,
  subcategory_5 text,
  subcategory_6 text,
  subcategory_7 text,
  subcategory_8 text,
  subcategory_9 text,
  subcategory_10 text,
  -- Full metadata for every subcategory, including any beyond the ten display
  -- fields. This guarantees that no existing subcategory data is lost when a
  -- category happens to have more than ten children.
  subcategory_ids jsonb not null default '[]'::jsonb,
  subcategory_count integer not null default 0,
  description text,
  image_url text,
  sort_order integer not null default 0,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- category_name is the unique business identifier. The stable internal PK is
-- the same UUID as the parent row in public.categories, so product foreign keys
-- and every storefront/admin link stay valid.
create unique index if not exists category_name_key
  on public.category (lower(category_name));
create index if not exists category_sort_idx
  on public.category (is_active, sort_order, category_name);

-- Rebuild one projected row from the normalised category/subcategory tables.
create or replace function public.hfd_refresh_category_projection(p_category_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  parent public.categories%rowtype;
  subs jsonb;
  names text[] := array_fill(null::text, array[10]);
  sub_count integer := 0;
  slot integer := 0;
  rec record;
begin
  select * into parent
  from public.categories
  where id = p_category_id;

  if not found then
    delete from public.category where id = p_category_id;
    return;
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
    'id', s.id,
    'name', s.name,
    'slug', s.slug,
    'description', s.description,
    'image_url', s.image_url,
    'is_active', s.is_active,
    'sort_order', s.sort_order
  ) order by s.sort_order, s.name), '[]'::jsonb)
  into subs
  from public.subcategories s
  where s.category_id = p_category_id;

  select count(*)::integer
  into sub_count
  from public.subcategories
  where category_id = p_category_id;

  for rec in
    select s.name
    from public.subcategories s
    where s.category_id = p_category_id
    order by s.sort_order, s.name
    limit 10
  loop
    slot := slot + 1;
    names[slot] := rec.name;
  end loop;

  insert into public.category (
    id, category_name, slug,
    subcategory_1, subcategory_2, subcategory_3, subcategory_4, subcategory_5,
    subcategory_6, subcategory_7, subcategory_8, subcategory_9, subcategory_10,
    subcategory_ids, subcategory_count,
    description, image_url, sort_order, is_active, updated_at
  ) values (
    parent.id, parent.name, parent.slug,
    names[1], names[2], names[3], names[4], names[5],
    names[6], names[7], names[8], names[9], names[10],
    subs, sub_count,
    parent.description, parent.image_url, parent.sort_order, parent.is_active, now()
  )
  on conflict (id) do update set
    category_name = excluded.category_name,
    slug = excluded.slug,
    subcategory_1 = excluded.subcategory_1,
    subcategory_2 = excluded.subcategory_2,
    subcategory_3 = excluded.subcategory_3,
    subcategory_4 = excluded.subcategory_4,
    subcategory_5 = excluded.subcategory_5,
    subcategory_6 = excluded.subcategory_6,
    subcategory_7 = excluded.subcategory_7,
    subcategory_8 = excluded.subcategory_8,
    subcategory_9 = excluded.subcategory_9,
    subcategory_10 = excluded.subcategory_10,
    subcategory_ids = excluded.subcategory_ids,
    subcategory_count = excluded.subcategory_count,
    description = excluded.description,
    image_url = excluded.image_url,
    sort_order = excluded.sort_order,
    is_active = excluded.is_active,
    updated_at = now();
end;
$$;

create or replace function public.hfd_category_projection_from_categories()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    perform public.hfd_refresh_category_projection(old.id);
  else
    perform public.hfd_refresh_category_projection(new.id);
  end if;
  return null;
end;
$$;

create or replace function public.hfd_category_projection_from_subcategories()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    perform public.hfd_refresh_category_projection(old.category_id);
  elsif tg_op = 'UPDATE' and old.category_id is distinct from new.category_id then
    perform public.hfd_refresh_category_projection(old.category_id);
    perform public.hfd_refresh_category_projection(new.category_id);
  else
    perform public.hfd_refresh_category_projection(new.category_id);
  end if;
  return null;
end;
$$;

drop trigger if exists category_projection_categories on public.categories;
create trigger category_projection_categories
after insert or update or delete on public.categories
for each row execute function public.hfd_category_projection_from_categories();

drop trigger if exists category_projection_subcategories on public.subcategories;
create trigger category_projection_subcategories
after insert or update or delete on public.subcategories
for each row execute function public.hfd_category_projection_from_subcategories();

-- The projection is generated from the normalised tables. Managers write
-- categories/subcategories through the existing admin UI and RLS policies; the
-- triggers above refresh public.category transactionally.
alter table public.category enable row level security;

drop policy if exists "category_public_read" on public.category;
create policy "category_public_read" on public.category
for select to anon, authenticated
using (is_active or public.hfd_has_role(array['admin']));

drop policy if exists "category_admin_read" on public.category;
create policy "category_admin_read" on public.category
for select to authenticated
using (public.hfd_has_role(array['admin']));

grant select on public.category to anon, authenticated;

-- Backfill every existing category without deleting or renaming anything.
do $$
declare
  rec record;
begin
  for rec in
    select id from public.categories order by sort_order, name
  loop
    perform public.hfd_refresh_category_projection(rec.id);
  end loop;
end;
$$;

-- Refresh the Supabase Data API schema cache so the new table and columns are
-- available immediately after this migration runs.
notify pgrst, 'reload schema';

commit;
