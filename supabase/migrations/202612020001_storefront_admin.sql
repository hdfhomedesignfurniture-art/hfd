-- HFD storefront/admin extension. Safe to apply after 202612010001_initial_hfd_schema.sql.
create table if not exists public.cart_items (
  user_id uuid not null references public.profiles(id) on delete cascade,
  product_id text not null references public.products(id) on delete cascade,
  quantity integer not null check (quantity > 0 and quantity <= 99),
  selected_options jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now(),
  primary key(user_id,product_id)
);
alter table public.cart_items enable row level security;
drop policy if exists "cart_items_owner_all" on public.cart_items;
create policy "cart_items_owner_all" on public.cart_items for all to authenticated
using(user_id=auth.uid()) with check(user_id=auth.uid());
create index if not exists products_active_category_idx on public.products(category,is_active);
create index if not exists cart_items_user_updated_idx on public.cart_items(user_id,updated_at desc);
-- Stock and variant information are stored in products.attributes JSONB to preserve
-- compatibility with the existing 71-item frontend catalogue and its product schema.
