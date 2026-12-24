-- HFD AI Creative Studio history and structured product colour variants.
-- Homepage hero banner advertisements live in their own independent migration:
--   202612110001_hero_banners.sql
--
-- Safe to run after:
--   202612010001_initial_hfd_schema.sql
--   202612060001_account_addresses_skus.sql
--   202612090001_product_import_manual_sku.sql
--
-- Additive and idempotent. No existing product, customer, order, category or
-- storage object is modified or deleted. Colour variants are stored inside the
-- existing products.attributes JSONB column (key: color_variants) so this
-- migration works even while the optional native product columns have not been
-- applied. Every image reference points at the existing storage buckets.

begin;

create extension if not exists pgcrypto;

-- ---------------------------------------------------------------------------
-- AI Creative Studio creations
-- ---------------------------------------------------------------------------
create table if not exists public.ai_creations (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  parent_id uuid references public.ai_creations(id) on delete set null,
  tool text not null check (tool in (
    'product-photography','room-designer','reference-transformation',
    'product-360','background-editor'
  )),
  title text not null default 'HFD AI creation',
  prompt text,
  product_id text references public.products(id) on delete set null,
  product_name text,
  product_color text,
  model text,
  status text not null default 'complete' check (status in ('queued','processing','complete','failed')),
  reference_paths jsonb not null default '[]'::jsonb,
  generated_path text,
  generated_mime text,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists ai_creations_user_created_idx
  on public.ai_creations (user_id, created_at desc);
create index if not exists ai_creations_tool_idx
  on public.ai_creations (user_id, tool, created_at desc);
create index if not exists ai_creations_product_idx
  on public.ai_creations (product_id) where product_id is not null;
create index if not exists ai_creations_parent_idx
  on public.ai_creations (parent_id) where parent_id is not null;

alter table public.ai_creations enable row level security;

drop policy if exists "ai_creations_owner_select" on public.ai_creations;
create policy "ai_creations_owner_select" on public.ai_creations
  for select to authenticated
  using (user_id = auth.uid() or public.hfd_has_role(array['admin']));

drop policy if exists "ai_creations_owner_insert" on public.ai_creations;
create policy "ai_creations_owner_insert" on public.ai_creations
  for insert to authenticated
  with check (user_id = auth.uid());

drop policy if exists "ai_creations_owner_update" on public.ai_creations;
create policy "ai_creations_owner_update" on public.ai_creations
  for update to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

drop policy if exists "ai_creations_owner_delete" on public.ai_creations;
create policy "ai_creations_owner_delete" on public.ai_creations
  for delete to authenticated
  using (user_id = auth.uid() or public.hfd_has_role(array['admin']));

-- ---------------------------------------------------------------------------
-- Structured product colour variants
-- ---------------------------------------------------------------------------
-- No table change is required: the admin product form persists each variant as
-- an element of products.attributes -> 'color_variants', for example:
--
--   {
--     "name": "Sand",
--     "hex": "#cbb79a",
--     "active": true,
--     "sku": "HFD-001002-SAND",          -- optional variation SKU
--     "image": "https://.../sand-main.jpg",
--     "images": ["https://.../sand-2.jpg", "https://.../sand-3.jpg"]
--   }
--
-- Image URLs are files in the public hfd-product-media bucket. A GIN index
-- keeps catalogue lookups by variant fast as the catalogue grows.
create index if not exists products_color_variants_idx
  on public.products using gin ((attributes -> 'color_variants'))
  where jsonb_typeof(attributes -> 'color_variants') = 'array';

commit;
