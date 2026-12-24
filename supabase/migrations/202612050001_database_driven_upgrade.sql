-- HFD database-driven catalogue, cart, and order upgrade.
-- Safe to run after:
--   202612010001_initial_hfd_schema.sql
--   202612020001_storefront_admin.sql
--   202612030001_production_readiness.sql
--
-- This migration is additive and preserves every existing product, customer,
-- profile, order, and order item. It never resets the database and never drops
-- business data.
--
-- Run this file once in Supabase Dashboard > SQL Editor.

begin;

create extension if not exists pgcrypto;

-- ---------------------------------------------------------------------------
-- 1. Shared updated_at helper
-- ---------------------------------------------------------------------------
create or replace function public.hfd_touch_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

-- ---------------------------------------------------------------------------
-- 2. Categories and subcategories
-- ---------------------------------------------------------------------------
create table if not exists public.categories (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  slug text not null,
  description text,
  image_url text,
  is_active boolean not null default true,
  sort_order integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.categories
  add column if not exists image_url text;

create unique index if not exists categories_slug_key on public.categories (lower(slug));
create unique index if not exists categories_name_key on public.categories (lower(name));

create table if not exists public.subcategories (
  id uuid primary key default gen_random_uuid(),
  category_id uuid not null references public.categories(id) on delete restrict,
  name text not null,
  slug text not null,
  description text,
  image_url text,
  is_active boolean not null default true,
  sort_order integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists subcategories_category_slug_key on public.subcategories (category_id, lower(slug));
create unique index if not exists subcategories_category_name_key on public.subcategories (category_id, lower(name));
create index if not exists subcategories_category_sort_idx on public.subcategories (category_id, sort_order, name);

drop trigger if exists categories_touch_updated_at on public.categories;
create trigger categories_touch_updated_at
before update on public.categories
for each row execute function public.hfd_touch_updated_at();

drop trigger if exists subcategories_touch_updated_at on public.subcategories;
create trigger subcategories_touch_updated_at
before update on public.subcategories
for each row execute function public.hfd_touch_updated_at();

alter table public.categories enable row level security;
alter table public.subcategories enable row level security;

drop policy if exists "categories_public_read" on public.categories;
create policy "categories_public_read" on public.categories
for select to anon, authenticated
using (is_active or public.hfd_has_role(array['admin']));

drop policy if exists "categories_admin_all" on public.categories;
create policy "categories_admin_all" on public.categories
for all to authenticated
using (public.hfd_has_role(array['admin']))
with check (public.hfd_has_role(array['admin']));

drop policy if exists "subcategories_public_read" on public.subcategories;
create policy "subcategories_public_read" on public.subcategories
for select to anon, authenticated
using (
  (is_active and exists (
    select 1 from public.categories c
    where c.id = category_id and c.is_active
  ))
  or public.hfd_has_role(array['admin'])
);

drop policy if exists "subcategories_admin_all" on public.subcategories;
create policy "subcategories_admin_all" on public.subcategories
for all to authenticated
using (public.hfd_has_role(array['admin']))
with check (public.hfd_has_role(array['admin']));

grant select on public.categories, public.subcategories to anon, authenticated;
grant insert, update, delete on public.categories, public.subcategories to authenticated;

-- Seed the categories already used by the HFD storefront. Existing rows are kept.
insert into public.categories (name, slug, image_url, sort_order) values
  ('Bedroom', 'bedroom', 'images/categories/bedroom.jpg', 10),
  ('Living Room', 'living-room', 'images/categories/living-room.jpg', 20),
  ('Dining Room', 'dining-room', 'images/categories/dining-room.jpg', 30),
  ('Seating', 'seating', null, 40),
  ('Children Bedrooms', 'children-bedrooms', 'images/categories/bedroom.jpg', 50),
  ('Outdoor', 'outdoor', 'images/categories/living-room.jpg', 60),
  ('Lighting', 'lighting', null, 70),
  ('Accessories', 'accessories', null, 80),
  ('TV Units', 'tv-units', null, 90),
  ('Mirrors', 'mirrors', null, 100),
  ('Decoration', 'decoration', null, 110),
  ('Tables', 'table', null, 120)
on conflict do nothing;

-- Add any other legacy category text values already used by products.
insert into public.categories (name, slug, sort_order)
select distinct
  initcap(replace(btrim(p.category), '-', ' ')),
  lower(btrim(p.category)),
  500
from public.products p
where p.category is not null and btrim(p.category) <> ''
on conflict do nothing;

-- Add legacy product subcategory values, scoped to their category.
insert into public.subcategories (category_id, name, slug, sort_order)
select distinct
  c.id,
  initcap(replace(btrim(p.attributes ->> 'subcategory'), '-', ' ')),
  lower(btrim(p.attributes ->> 'subcategory')),
  500
from public.products p
join public.categories c on lower(c.slug) = lower(btrim(p.category))
where p.attributes ->> 'subcategory' is not null
  and btrim(p.attributes ->> 'subcategory') <> ''
on conflict do nothing;

-- ---------------------------------------------------------------------------
-- 3. Products: dynamic category links, measurement unit, permanent IDs
-- ---------------------------------------------------------------------------
alter table public.products add column if not exists category_id uuid references public.categories(id) on delete restrict;
alter table public.products add column if not exists subcategory_id uuid references public.subcategories(id) on delete restrict;
alter table public.products add column if not exists size_unit text not null default 'CM';
alter table public.products add column if not exists size_value numeric(10,2);

-- If a previous partial run created the subcategory link with ON DELETE SET NULL,
-- replace it so a category/subcategory that still has products can never be deleted.
do $$
declare
  fk_name text;
begin
  select conname into fk_name
  from pg_constraint
  where conrelid = 'public.products'::regclass
    and contype = 'f'
    and confrelid = 'public.subcategories'::regclass
  limit 1;

  if fk_name is not null then
    execute format('alter table public.products drop constraint %I', fk_name);
  end if;

  alter table public.products
    add constraint products_subcategory_id_fkey
    foreign key (subcategory_id) references public.subcategories(id) on delete restrict;
end;
$$;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'products_size_unit_check'
      and conrelid = 'public.products'::regclass
  ) then
    alter table public.products
      add constraint products_size_unit_check check (size_unit in ('CM', 'M'));
  end if;
  if not exists (
    select 1 from pg_constraint
    where conname = 'products_size_value_check'
      and conrelid = 'public.products'::regclass
  ) then
    alter table public.products
      add constraint products_size_value_check check (size_value is null or size_value >= 0);
  end if;
end;
$$;

create index if not exists products_category_id_idx on public.products (category_id, is_active);
create index if not exists products_subcategory_id_idx on public.products (subcategory_id, is_active);

-- Link existing products to the new category records without changing their
-- existing IDs, names, prices, images, or legacy category text.
update public.products p
set category_id = c.id
from public.categories c
where p.category_id is null
  and p.category is not null
  and lower(c.slug) = lower(btrim(p.category));

update public.products p
set subcategory_id = s.id
from public.subcategories s
join public.categories c on c.id = s.category_id
where p.subcategory_id is null
  and p.category_id = c.id
  and p.attributes ->> 'subcategory' is not null
  and lower(s.slug) = lower(btrim(p.attributes ->> 'subcategory'));

-- Keep the legacy category/subcategory text in sync whenever an administrator
-- selects real category IDs. This lets older storefront pages keep working.
create or replace function public.hfd_sync_product_category()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  attrs jsonb;
begin
  attrs := coalesce(new.attributes, '{}'::jsonb);

  if new.category_id is not null then
    select c.slug into new.category
    from public.categories c
    where c.id = new.category_id;
  end if;

  if new.subcategory_id is not null then
    if new.category_id is not null and not exists (
      select 1 from public.subcategories s
      where s.id = new.subcategory_id and s.category_id = new.category_id
    ) then
      raise exception 'The selected subcategory does not belong to the selected category.'
        using errcode = '23514';
    end if;

    attrs := jsonb_set(
      coalesce(new.attributes, '{}'::jsonb),
      '{subcategory}',
      to_jsonb((select s.slug from public.subcategories s where s.id = new.subcategory_id)),
      true
    );
  elsif tg_op = 'UPDATE' then
    attrs := attrs - 'subcategory';
  end if;

  new.attributes := attrs;
  return new;
end;
$$;

drop trigger if exists hfd_sync_product_category_trigger on public.products;
drop trigger if exists hfd_sync_product_category_insert on public.products;
drop trigger if exists hfd_sync_product_category_update on public.products;
create trigger hfd_sync_product_category_insert
before insert on public.products
for each row execute function public.hfd_sync_product_category();
create trigger hfd_sync_product_category_update
before update of category_id, subcategory_id on public.products
for each row execute function public.hfd_sync_product_category();

-- Permanent, automatically generated product IDs. Existing IDs such as #1005
-- are retained. The sequence starts after the highest existing numeric ID, so
-- deleted IDs are never reused. Authenticated administrators cannot supply an
-- ID: the trigger replaces any supplied value with the next generated ID.
create sequence if not exists public.hfd_product_id_seq start with 1001;

do $$
declare
  max_id bigint;
  seq_last bigint;
  seq_called boolean;
  target bigint;
begin
  select coalesce(max((regexp_replace(id, '[^0-9]', '', 'g'))::bigint), 1000)
  into max_id
  from public.products
  where id ~ '^#[0-9]+$';

  select last_value, is_called into seq_last, seq_called
  from public.hfd_product_id_seq;

  -- Never move the sequence backwards: deleted product IDs must not be reused
  -- when this migration is run again.
  target := greatest(max_id, case when seq_called then seq_last else seq_last - 1 end);
  perform setval('public.hfd_product_id_seq', target, true);
end;
$$;

create or replace function public.hfd_next_product_id()
returns text
language sql
volatile
as $$
  select '#' || nextval('public.hfd_product_id_seq')::text;
$$;

create or replace function public.hfd_guard_product_id()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  request_role text;
begin
  if tg_op = 'UPDATE' then
    -- An existing product ID can never be changed.
    new.id := old.id;
    return new;
  end if;

  request_role := coalesce(
    nullif(current_setting('request.jwt.claim.role', true), ''),
    nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role',
    current_user
  );

  if new.id is null or btrim(new.id) = '' then
    new.id := public.hfd_next_product_id();
  elsif request_role not in ('service_role', 'postgres', 'supabase_admin', 'supabase_storage_admin') then
    -- Admin UI inserts are authenticated requests. Ignore any ID supplied by
    -- the browser and issue a permanent system ID instead.
    new.id := public.hfd_next_product_id();
  end if;

  return new;
end;
$$;

drop trigger if exists hfd_product_id_guard on public.products;
create trigger hfd_product_id_guard
before insert or update on public.products
for each row execute function public.hfd_guard_product_id();

-- ---------------------------------------------------------------------------
-- 4. Cart: persist one row per product + variant after sign-in
-- ---------------------------------------------------------------------------
alter table public.cart_items add column if not exists item_key text;
alter table public.cart_items add column if not exists id uuid not null default gen_random_uuid();
alter table public.cart_items add column if not exists unit_price numeric(12,2);
alter table public.cart_items add column if not exists created_at timestamptz not null default now();

create unique index if not exists cart_items_id_key on public.cart_items (id);

update public.cart_items
set item_key = product_id || '|' ||
  coalesce(selected_options ->> 'color', '') || '|' ||
  coalesce(selected_options ->> 'size', '')
where item_key is null or btrim(item_key) = '';

alter table public.cart_items alter column item_key set not null;

do $$
begin
  if exists (
    select 1 from pg_constraint
    where conname = 'cart_items_pkey'
      and conrelid = 'public.cart_items'::regclass
  ) then
    alter table public.cart_items drop constraint cart_items_pkey;
  end if;
end;
$$;

-- Merge any duplicate cart rows that would block the new unique index.
with grouped as (
  select user_id, item_key, least(sum(quantity), 99) as quantity, max(updated_at) as updated_at
  from public.cart_items
  group by user_id, item_key
  having count(*) > 1
)
update public.cart_items c
set quantity = g.quantity, updated_at = coalesce(g.updated_at, c.updated_at)
from grouped g
where c.user_id = g.user_id and c.item_key = g.item_key;

delete from public.cart_items c
using public.cart_items d
where c.user_id = d.user_id and c.item_key = d.item_key and c.ctid < d.ctid;

create unique index if not exists cart_items_user_item_key_idx on public.cart_items (user_id, item_key);
create index if not exists cart_items_product_idx on public.cart_items (product_id);
create index if not exists cart_items_user_updated_idx on public.cart_items (user_id, updated_at desc);

-- ---------------------------------------------------------------------------
-- 5. Orders and order items: idempotency, snapshots, admin details
-- ---------------------------------------------------------------------------
create sequence if not exists public.hfd_order_number_seq start with 1;

alter table public.orders add column if not exists idempotency_key text;
alter table public.orders add column if not exists order_number text;
alter table public.orders add column if not exists admin_note text;
alter table public.orders add column if not exists city text;
alter table public.orders add column if not exists discount numeric(12,2) not null default 0;
alter table public.orders add column if not exists shipping_status text not null default 'pending';

-- Give historical orders that pre-date this migration a stable, readable number.
update public.orders
set order_number = 'HFD-LEGACY-' || upper(substr(replace(id::text, '-', ''), 1, 12))
where order_number is null or btrim(order_number) = '';

update public.orders
set city = coalesce(city, shipping_address ->> 'city')
where city is null and shipping_address is not null;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'orders_discount_check' and conrelid = 'public.orders'::regclass
  ) then
    alter table public.orders
      add constraint orders_discount_check check (discount >= 0);
  end if;
end;
$$;

create unique index if not exists orders_idempotency_key_idx
  on public.orders (idempotency_key)
  where idempotency_key is not null;
create unique index if not exists orders_order_number_idx
  on public.orders (order_number)
  where order_number is not null;

create or replace function public.hfd_set_order_number()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.order_number is null or btrim(new.order_number) = '' then
    new.order_number := 'HFD-' || to_char(now(), 'YYYYMMDD') || '-' ||
      lpad(nextval('public.hfd_order_number_seq')::text, 4, '0');
  end if;
  return new;
end;
$$;

drop trigger if exists hfd_set_order_number_trigger on public.orders;
create trigger hfd_set_order_number_trigger
before insert on public.orders
for each row execute function public.hfd_set_order_number();

drop trigger if exists orders_touch_updated_at on public.orders;
create trigger orders_touch_updated_at
before update on public.orders
for each row execute function public.hfd_touch_updated_at();

alter table public.order_items add column if not exists product_image text;
alter table public.order_items add column if not exists subtotal numeric(12,2);
alter table public.order_items add column if not exists sku text;
alter table public.order_items add column if not exists size_unit text;
alter table public.order_items add column if not exists category_name text;
alter table public.order_items add column if not exists product_details jsonb not null default '{}'::jsonb;

update public.order_items
set subtotal = round(unit_price * quantity, 2)
where subtotal is null;

-- Public top-selling aggregate. It exposes only product identifiers, names and
-- units sold. It never exposes customer details, order totals, or addresses.
create or replace function public.hfd_top_selling(p_limit integer default 8)
returns table (
  product_id text,
  product_name text,
  units_sold bigint
)
language sql
stable
security definer
set search_path = ''
as $$
  select
    oi.product_id,
    max(oi.product_name) as product_name,
    sum(oi.quantity)::bigint as units_sold
  from public.order_items oi
  join public.orders o on o.id = oi.order_id
  where o.status not in ('cancelled', 'refunded')
    and oi.product_id is not null
  group by oi.product_id
  order by units_sold desc, max(oi.product_name) asc
  limit greatest(1, least(coalesce(p_limit, 8), 24));
$$;

grant execute on function public.hfd_top_selling(integer) to anon, authenticated;

-- Refresh the Supabase Data API schema cache so the new tables/columns are
-- available immediately after this migration runs.
notify pgrst, 'reload schema';

commit;
