-- HFD production readiness extension. Safe to apply after 202612020001_storefront_admin.sql.
-- Preserves existing data/tables; uses additive changes only.

alter table public.cart_items add column if not exists selected_options jsonb not null default '{}'::jsonb;

-- Profiles: allow authenticated user to insert own profile row (needed when trigger missed or for manual recovery).
drop policy if exists "profiles_insert_own" on public.profiles;
create policy "profiles_insert_own" on public.profiles for insert to authenticated
with check (id = auth.uid());

-- Shipping settings managed by admins, readable publicly for checkout.
create table if not exists public.shipping_settings (
  id text primary key default 'default',
  is_active boolean not null default true,
  currency text not null default 'EGP',
  free_shipping_threshold numeric(12,2) not null default 25000 check (free_shipping_threshold >= 0),
  default_fee numeric(12,2) not null default 250 check (default_fee >= 0),
  zones jsonb not null default '[]'::jsonb,
  options jsonb not null default '[]'::jsonb,
  updated_at timestamptz not null default now(),
  updated_by uuid references public.profiles(id) on delete set null
);

insert into public.shipping_settings (id, is_active, currency, free_shipping_threshold, default_fee, zones, options)
values (
  'default', true, 'EGP', 25000, 250,
  '[{"id":"cairo-giza","name":"Cairo & Giza","fee":250,"eta":"2-5 business days","active":true},{"id":"alex","name":"Alexandria","fee":350,"eta":"3-7 business days","active":true},{"id":"other","name":"Other Egypt","fee":450,"eta":"5-10 business days","active":true}]'::jsonb,
  '[{"id":"standard","name":"Standard delivery","fee_adjustment":0,"active":true}]'::jsonb
) on conflict (id) do nothing;

alter table public.shipping_settings enable row level security;
drop policy if exists "shipping_settings_read_all" on public.shipping_settings;
create policy "shipping_settings_read_all" on public.shipping_settings for select to anon, authenticated using (true);
drop policy if exists "shipping_settings_admin_all" on public.shipping_settings;
create policy "shipping_settings_admin_all" on public.shipping_settings for all to authenticated
using (public.hfd_has_role(array['admin'])) with check (public.hfd_has_role(array['admin']));

-- Order/payment hardening
alter table public.orders add column if not exists payment_reference text;
alter table public.orders add column if not exists payment_provider text;
alter table public.orders add column if not exists shipping_zone text;
alter table public.orders add column if not exists shipping_option text;

-- Allow customers to update only their own pending/unpaid order for payment status sync? No: keep updates staff-only.
-- Add admin delete policy for orders cleanup (optional) - not granted; keep conservative.

-- Indexes
create index if not exists orders_payment_reference_idx on public.orders(payment_reference);
create index if not exists orders_created_idx on public.orders(created_at desc);

-- Ensure order_items insert checks product exists and belongs to active order owner; existing policy ok.
-- Allow admins to insert order items for manual orders? not needed.

-- Storage: ensure product-media bucket exists (idempotent from initial migration)
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('hfd-product-media','hfd-product-media', true, 10485760, array['image/jpeg','image/png','image/webp'])
on conflict (id) do nothing;
