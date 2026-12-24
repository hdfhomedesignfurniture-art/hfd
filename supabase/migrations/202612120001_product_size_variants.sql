-- HFD per-size dimensions and individual prices.
-- Safe to run after every earlier migration, including
--   202612080001_centralized_category_and_flexible_size.sql
--   202612100001_ai_studio_hero_banners_color_variants.sql
--
-- Additive and idempotent. No product, image, customer, order, setting, or
-- existing measurement is deleted or reset.
--
-- Canonical shape (stored in public.products.size_variants):
--   [
--     {
--       "id": "king-180x200",
--       "label": "King",
--       "width_cm": 180,
--       "depth_cm": 200,
--       "height_cm": 60,
--       "price": 24500,
--       "available": true
--     }
--   ]
--
-- The application also mirrors the array into products.attributes.size_variants
-- so deployments that have not applied this migration keep working. The native
-- column below is the forward-compatible, queryable store.

begin;

-- ---------------------------------------------------------------------------
-- 1. Native size_variants column
-- ---------------------------------------------------------------------------
alter table public.products
  add column if not exists size_variants jsonb not null default '[]'::jsonb;

-- Every row must hold a JSON array. Existing NULLs (defensive) become [].
update public.products
set size_variants = '[]'::jsonb
where size_variants is null;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'products_size_variants_is_array'
      and conrelid = 'public.products'::regclass
  ) then
    alter table public.products
      add constraint products_size_variants_is_array
      check (jsonb_typeof(size_variants) = 'array');
  end if;
end;
$$;

create index if not exists products_size_variants_gin
  on public.products using gin (size_variants jsonb_path_ops);

-- ---------------------------------------------------------------------------
-- 2. Backfill from the backward-compatible attributes payload
-- ---------------------------------------------------------------------------
-- Only rows that have never used the native column are touched, so a later
-- admin edit through the application is never overwritten by an old value.
update public.products
set size_variants = attributes -> 'size_variants'
where jsonb_typeof(attributes -> 'size_variants') = 'array'
  and jsonb_array_length(attributes -> 'size_variants') > 0
  and (size_variants is null or size_variants = '[]'::jsonb);

-- Keep the legacy label list aligned with the structured variants.
update public.products
set attributes = jsonb_set(
  coalesce(attributes, '{}'::jsonb),
  '{sizes}',
  coalesce((
    select jsonb_agg(variant ->> 'label')
    from jsonb_array_elements(size_variants) as variant
    where nullif(btrim(variant ->> 'label'), '') is not null
  ), '[]'::jsonb),
  true
)
where jsonb_array_length(size_variants) > 0;

comment on column public.products.size_variants is
  'Per-size variations: immutable id, label, width/depth/height in cm, individual price in EGP, and availability.';

notify pgrst, 'reload schema';

commit;
