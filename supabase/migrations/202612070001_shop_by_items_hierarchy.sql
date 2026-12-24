-- HFD exact "Shop by items" hierarchy.
-- Safe to run after:
--   202612010001_initial_hfd_schema.sql
--   202612020001_storefront_admin.sql
--   202612030001_production_readiness.sql
--   202612050001_database_driven_upgrade.sql
--   202612060001_account_addresses_skus.sql
--
-- This migration is additive and idempotent. It never deletes a category, a
-- product, an order, or a customer. Legacy category rows are kept for history
-- and are only deactivated after their products have been linked to the
-- canonical hierarchy below.
--
-- Canonical storefront hierarchy:
--   Seating     : Poufs, Sofa, Arm Chair, Dining Chair, Ottomans, Bench
--   Bedrooms    : Beds, Nightstands
--   TV Units    : (no subcategories)
--   Mirrors     : (no subcategories)
--   Tables      : Console, Side Table, Coffee Table, Dining Table
--   Side Boards : (no subcategories)
--   Decoration  : Table Lamp, Vases & Pots
--
-- Run this file once in Supabase Dashboard > SQL Editor.

begin;

-- ---------------------------------------------------------------------------
-- 0. Resolve legacy name/slug collisions before inserting canonicals
-- ---------------------------------------------------------------------------
-- Earlier migrations seed a category named "Tables" with the legacy slug
-- "table" (and a partial run could leave other aliases). Categories have a
-- unique lower(name) index, so inserting a canonical row would otherwise be
-- skipped. Promote the existing row in place instead of deleting it, so its
-- historical references survive.
do $$
declare
  rec record;
begin
  for rec in
    select * from (values
      ('Seating',     'seating'),
      ('Bedrooms',    'bedrooms'),
      ('TV Units',    'tv-units'),
      ('Mirrors',     'mirrors'),
      ('Tables',      'tables'),
      ('Side Boards', 'side-boards'),
      ('Decoration',  'decoration')
    ) as v(name, slug)
  loop
    if not exists (select 1 from public.categories where lower(slug) = lower(rec.slug))
       and exists (select 1 from public.categories where lower(name) = lower(rec.name)) then
      update public.categories
      set slug = rec.slug
      where lower(name) = lower(rec.name)
        and not exists (
          select 1 from public.categories other
          where lower(other.slug) = lower(rec.slug)
        );
    end if;
  end loop;
end;
$$;

-- ---------------------------------------------------------------------------
-- 1. The seven canonical parent categories
-- ---------------------------------------------------------------------------
insert into public.categories (name, slug, image_url, sort_order, is_active) values
  ('Seating',     'seating',     'images/categories/living-room.jpg', 10, true),
  ('Bedrooms',    'bedrooms',    'images/categories/bedroom.jpg',     20, true),
  ('TV Units',    'tv-units',    'images/categories/tv-units.jpg',     30, true),
  ('Mirrors',     'mirrors',     'images/categories/mirrors.jpg',      40, true),
  ('Tables',      'tables',      'images/categories/dining-room.jpg',  50, true),
  ('Side Boards', 'side-boards', 'images/categories/accessories.jpg',  60, true),
  ('Decoration',  'decoration',  'images/categories/lighting.jpg',     70, true)
on conflict do nothing;

-- Keep canonical rows active, ordered, and visibly branded even if an earlier
-- partial migration already created them.
update public.categories c
set is_active = true,
    sort_order = v.sort_order,
    image_url = coalesce(nullif(btrim(c.image_url), ''), v.image_url)
from (values
  ('seating',     'images/categories/living-room.jpg', 10),
  ('bedrooms',    'images/categories/bedroom.jpg',     20),
  ('tv-units',    'images/categories/tv-units.jpg',     30),
  ('mirrors',     'images/categories/mirrors.jpg',      40),
  ('tables',      'images/categories/dining-room.jpg',  50),
  ('side-boards', 'images/categories/accessories.jpg',  60),
  ('decoration',  'images/categories/lighting.jpg',     70)
) as v(slug, image_url, sort_order)
where lower(c.slug) = v.slug;

-- ---------------------------------------------------------------------------
-- 2. The exact subcategories under each parent
-- ---------------------------------------------------------------------------
insert into public.subcategories (category_id, name, slug, sort_order, is_active)
select c.id, v.name, v.slug, v.sort_order, true
from (values
  ('seating',     'Poufs',         'poufs',         10),
  ('seating',     'Sofa',          'sofa',          20),
  ('seating',     'Arm Chair',     'arm-chair',     30),
  ('seating',     'Dining Chair',  'dining-chair',  40),
  ('seating',     'Ottomans',      'ottomans',      50),
  ('seating',     'Bench',         'bench',         60),
  ('bedrooms',    'Beds',          'beds',          10),
  ('bedrooms',    'Nightstands',   'nightstands',   20),
  ('tables',      'Console',       'console',       10),
  ('tables',      'Side Table',    'side-table',    20),
  ('tables',      'Coffee Table',  'coffee-table',  30),
  ('tables',      'Dining Table',  'dining-table',  40),
  ('decoration',  'Table Lamp',    'table-lamp',    10),
  ('decoration',  'Vases & Pots',  'vases-pots',    20)
) as v(category_slug, name, slug, sort_order)
join public.categories c on lower(c.slug) = v.category_slug
on conflict do nothing;

-- Normalise rows that already exist from an earlier partial run.
update public.subcategories s
set is_active = true,
    sort_order = v.sort_order,
    name = v.name
from (values
  ('seating',     'Poufs',         'poufs',         10),
  ('seating',     'Sofa',          'sofa',          20),
  ('seating',     'Arm Chair',     'arm-chair',     30),
  ('seating',     'Dining Chair',  'dining-chair',  40),
  ('seating',     'Ottomans',      'ottomans',      50),
  ('seating',     'Bench',         'bench',         60),
  ('bedrooms',    'Beds',          'beds',          10),
  ('bedrooms',    'Nightstands',   'nightstands',   20),
  ('tables',      'Console',       'console',       10),
  ('tables',      'Side Table',    'side-table',    20),
  ('tables',      'Coffee Table',  'coffee-table',  30),
  ('tables',      'Dining Table',  'dining-table',  40),
  ('decoration',  'Table Lamp',    'table-lamp',    10),
  ('decoration',  'Vases & Pots',  'vases-pots',    20)
) as v(category_slug, name, slug, sort_order)
join public.categories c on lower(c.slug) = v.category_slug
where s.category_id = c.id and lower(s.slug) = v.slug;

-- ---------------------------------------------------------------------------
-- 3. Move existing products from the legacy room taxonomy to the canonical one
-- ---------------------------------------------------------------------------
-- Products keep their internal ID, SKU, name, price, images, stock and history.
-- Only category_id/subcategory_id are normalised. The existing
-- hfd_sync_product_category trigger updates the legacy category text and the
-- attributes.subcategory snapshot automatically.
do $$
declare
  rec record;
  legacy_category text;
  legacy_subcategory text;
  target_category text;
  target_subcategory text;
  target_category_id uuid;
  target_subcategory_id uuid;
begin
  for rec in
    select id, name, category, attributes
    from public.products
    order by id
  loop
    legacy_category := lower(btrim(coalesce(rec.category, '')));
    legacy_subcategory := lower(btrim(coalesce(rec.attributes ->> 'subcategory', '')));
    target_category := null;
    target_subcategory := null;

    if legacy_category in ('bedroom', 'bedrooms', 'children-bedrooms') then
      target_category := 'bedrooms';
      if legacy_subcategory in ('bed', 'beds') then
        target_subcategory := 'beds';
      elsif legacy_subcategory in ('nightside', 'nightstand', 'nightstands') then
        target_subcategory := 'nightstands';
      end if;

    elsif legacy_category in ('living-room', 'seating') then
      if legacy_subcategory in ('pouf', 'poufs') then
        target_category := 'seating'; target_subcategory := 'poufs';
      elsif legacy_subcategory in ('sofa', 'sofas') then
        target_category := 'seating'; target_subcategory := 'sofa';
      elsif legacy_subcategory in ('arm-chair', 'armchair', 'chair') then
        target_category := 'seating'; target_subcategory := 'arm-chair';
      elsif legacy_subcategory in ('dining-chair') then
        target_category := 'seating'; target_subcategory := 'dining-chair';
      elsif legacy_subcategory in ('ottoman', 'ottomans') then
        target_category := 'seating'; target_subcategory := 'ottomans';
      elsif legacy_subcategory in ('bench', 'benches') then
        target_category := 'seating'; target_subcategory := 'bench';
      elsif legacy_subcategory in ('table', 'console', 'side-table', 'coffee-table', 'dining-table') then
        target_category := 'tables';
        if legacy_subcategory = 'console' then target_subcategory := 'console';
        elsif legacy_subcategory = 'side-table' then target_subcategory := 'side-table';
        elsif legacy_subcategory = 'coffee-table' then target_subcategory := 'coffee-table';
        elsif legacy_subcategory = 'dining-table' then target_subcategory := 'dining-table';
        end if;
      elsif legacy_subcategory in ('tv', 'tv-unit', 'tv-units') then
        target_category := 'tv-units';
      elsif legacy_subcategory in ('mirror', 'mirrors') then
        target_category := 'mirrors';
      elsif legacy_subcategory in ('sideboard', 'sideboards', 'side-boards', 'cabinet', 'shelf', 'shelving') then
        target_category := 'side-boards';
      elsif legacy_subcategory in ('lamp', 'table-lamp') then
        target_category := 'decoration'; target_subcategory := 'table-lamp';
      elsif legacy_subcategory in ('vase', 'vases', 'planter', 'pot', 'pots') then
        target_category := 'decoration'; target_subcategory := 'vases-pots';
      else
        target_category := 'seating';
      end if;

    elsif legacy_category in ('dining-room', 'dining') then
      if legacy_subcategory in ('chair', 'dining-chair') then
        target_category := 'seating'; target_subcategory := 'dining-chair';
      elsif legacy_subcategory in ('bench', 'benches') then
        target_category := 'seating'; target_subcategory := 'bench';
      elsif legacy_subcategory in ('sideboard', 'sideboards', 'side-boards', 'cabinet', 'shelf', 'shelving') then
        target_category := 'side-boards';
      else
        target_category := 'tables';
        if legacy_subcategory = 'table' then target_subcategory := 'dining-table';
        elsif legacy_subcategory = 'console' then target_subcategory := 'console';
        elsif legacy_subcategory = 'side-table' then target_subcategory := 'side-table';
        elsif legacy_subcategory = 'coffee-table' then target_subcategory := 'coffee-table';
        elsif legacy_subcategory = 'dining-table' then target_subcategory := 'dining-table';
        end if;
      end if;

    elsif legacy_category in ('tv-units', 'tv-unit') then
      target_category := 'tv-units';

    elsif legacy_category in ('mirrors', 'mirror') then
      target_category := 'mirrors';

    elsif legacy_category in ('accessories', 'lighting', 'decoration') then
      target_category := 'decoration';
      if legacy_subcategory in ('lamp', 'table-lamp') then
        target_subcategory := 'table-lamp';
      elsif legacy_subcategory in ('vase', 'vases', 'planter', 'pot', 'pots') then
        target_subcategory := 'vases-pots';
      end if;

    elsif legacy_category in ('tables', 'table') then
      target_category := 'tables';
      if legacy_subcategory = 'console' then target_subcategory := 'console';
      elsif legacy_subcategory = 'side-table' then target_subcategory := 'side-table';
      elsif legacy_subcategory = 'coffee-table' then target_subcategory := 'coffee-table';
      elsif legacy_subcategory = 'dining-table' then target_subcategory := 'dining-table';
      end if;

    elsif legacy_category in ('side-boards', 'sideboard', 'sideboards') then
      target_category := 'side-boards';

    elsif legacy_category = 'outdoor' then
      target_category := 'seating';
    end if;

    -- Generic legacy "table" products keep their room only when their name is
    -- clear enough to choose one of the four canonical table subcategories.
    if target_category = 'tables' and target_subcategory is null
       and legacy_subcategory in ('table', '') then
      if rec.name ilike '%coffee%' then
        target_subcategory := 'coffee-table';
      elsif rec.name ilike '%side%' then
        target_subcategory := 'side-table';
      elsif rec.name ilike '%console%' then
        target_subcategory := 'console';
      elsif rec.name ilike '%dining%' then
        target_subcategory := 'dining-table';
      end if;
    end if;

    if target_category is null then
      continue;
    end if;

    select c.id into target_category_id
    from public.categories c
    where lower(c.slug) = target_category
    limit 1;

    if target_category_id is null then
      continue;
    end if;

    target_subcategory_id := null;
    if target_subcategory is not null then
      select s.id into target_subcategory_id
      from public.subcategories s
      where s.category_id = target_category_id
        and lower(s.slug) = target_subcategory
      limit 1;
    end if;

    update public.products
    set category_id = target_category_id,
        subcategory_id = target_subcategory_id
    where id = rec.id;
  end loop;
end;
$$;

-- ---------------------------------------------------------------------------
-- 4. Retire only the known legacy room rows (never delete them)
-- ---------------------------------------------------------------------------
-- Their products have been moved above. Keeping the rows preserves historical
-- references and any admin notes, while removing them from the storefront and
-- from the product-form dropdowns (which only offer active categories).
update public.categories
set is_active = false
where lower(slug) in (
  'bedroom',
  'living-room',
  'dining-room',
  'children-bedrooms',
  'outdoor',
  'lighting',
  'accessories',
  'table'
);

-- The canonical category names are fixed. Update the display name only where
-- the canonical slug already exists and no other row owns the same name.
update public.categories c
set name = v.name
from (values
  ('seating',     'Seating'),
  ('bedrooms',    'Bedrooms'),
  ('tv-units',    'TV Units'),
  ('mirrors',     'Mirrors'),
  ('tables',      'Tables'),
  ('side-boards', 'Side Boards'),
  ('decoration',  'Decoration')
) as v(slug, name)
where lower(c.slug) = v.slug
  and not exists (
    select 1 from public.categories other
    where other.id <> c.id and lower(other.name) = lower(v.name)
  );

-- Refresh the Supabase Data API schema cache so the hierarchy is available
-- immediately after this migration runs.
notify pgrst, 'reload schema';

commit;
