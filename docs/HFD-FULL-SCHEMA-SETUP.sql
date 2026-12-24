-- HFD consolidated schema setup
-- Run once in Supabase Dashboard > SQL Editor.
-- Migration order follows filenames; includes the demo catalogue seed.

-- ===== 202612010001_initial_hfd_schema.sql =====
-- HFD initial production data model for Supabase (PostgreSQL).
-- Apply in Supabase SQL Editor. Never expose service_role keys in browser code.

create extension if not exists pgcrypto;

create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  full_name text,
  phone text,
  role text not null default 'customer' check (role in ('customer','employee','admin')),
  avatar_url text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- A new auth user always receives a customer profile. Privileged roles are assigned
-- manually by the project owner, never from user-supplied signup metadata.
create or replace function public.hfd_create_profile_for_user()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  insert into public.profiles (id, full_name, avatar_url)
  values (
    new.id,
    coalesce(new.raw_user_meta_data ->> 'full_name', new.raw_user_meta_data ->> 'name'),
    new.raw_user_meta_data ->> 'avatar_url'
  ) on conflict (id) do nothing;
  return new;
end;
$$;

drop trigger if exists hfd_auth_user_created on auth.users;
create trigger hfd_auth_user_created
after insert on auth.users for each row execute procedure public.hfd_create_profile_for_user();

-- Prevent customers/employees from changing their own role through the Data API.
create or replace function public.hfd_protect_profile_role()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.role is distinct from old.role
     and not exists (
       select 1 from public.profiles p
       where p.id = auth.uid() and p.role = 'admin'
     ) then
    raise exception 'Only an HFD administrator can change account roles';
  end if;
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists hfd_profile_role_guard on public.profiles;
create trigger hfd_profile_role_guard
before update on public.profiles for each row execute procedure public.hfd_protect_profile_role();

create table if not exists public.products (
  id text primary key,
  name text not null,
  description text,
  category text,
  price numeric(12,2) not null default 0 check (price >= 0),
  currency text not null default 'EGP',
  image_url text,
  images jsonb not null default '[]'::jsonb,
  attributes jsonb not null default '{}'::jsonb,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.wishlist_items (
  user_id uuid not null references public.profiles(id) on delete cascade,
  product_id text not null references public.products(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (user_id, product_id)
);

create table if not exists public.orders (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references public.profiles(id) on delete set null,
  status text not null default 'pending' check (status in ('pending','confirmed','processing','shipped','delivered','cancelled','refunded')),
  customer_name text not null,
  customer_email text not null,
  customer_phone text not null,
  shipping_address jsonb not null,
  subtotal numeric(12,2) not null default 0 check (subtotal >= 0),
  shipping_fee numeric(12,2) not null default 0 check (shipping_fee >= 0),
  total numeric(12,2) not null default 0 check (total >= 0),
  currency text not null default 'EGP',
  payment_method text,
  payment_status text not null default 'unpaid' check (payment_status in ('unpaid','pending','paid','failed','refunded')),
  customer_note text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.order_items (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.orders(id) on delete cascade,
  product_id text references public.products(id) on delete set null,
  product_name text not null,
  unit_price numeric(12,2) not null check (unit_price >= 0),
  quantity integer not null check (quantity > 0),
  selected_options jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create table if not exists public.ai_designs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  original_file_path text,
  generated_file_path text,
  room_type text,
  style text,
  palette text,
  preferences jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create table if not exists public.ai_conversations (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  title text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.ai_messages (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references public.ai_conversations(id) on delete cascade,
  role text not null check (role in ('user','assistant')),
  content text not null,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists orders_user_created_idx on public.orders(user_id, created_at desc);
create index if not exists orders_status_created_idx on public.orders(status, created_at desc);
create index if not exists ai_designs_user_created_idx on public.ai_designs(user_id, created_at desc);
create index if not exists ai_conversations_user_updated_idx on public.ai_conversations(user_id, updated_at desc);
create index if not exists ai_messages_conversation_created_idx on public.ai_messages(conversation_id, created_at);

-- SECURITY DEFINER role helper avoids recursive profile RLS policy evaluation.
create or replace function public.hfd_has_role(required_roles text[])
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.profiles p where p.id = auth.uid() and p.role = any(required_roles));
$$;

-- Enable RLS on every table exposed through Supabase's Data API.
alter table public.profiles enable row level security;
alter table public.products enable row level security;
alter table public.wishlist_items enable row level security;
alter table public.orders enable row level security;
alter table public.order_items enable row level security;
alter table public.ai_designs enable row level security;
alter table public.ai_conversations enable row level security;
alter table public.ai_messages enable row level security;

-- Profiles: users can read/update their own profile; admins can read/update all.
drop policy if exists "profiles_select_own_or_admin" on public.profiles;
create policy "profiles_select_own_or_admin" on public.profiles for select to authenticated
using (id = auth.uid() or public.hfd_has_role(array['admin']));
drop policy if exists "profiles_update_own_or_admin" on public.profiles;
create policy "profiles_update_own_or_admin" on public.profiles for update to authenticated
using (id = auth.uid() or public.hfd_has_role(array['admin']))
with check (id = auth.uid() or public.hfd_has_role(array['admin']));

-- Product catalogue is publicly readable when active. Only admins can mutate it.
drop policy if exists "products_read_active" on public.products;
create policy "products_read_active" on public.products for select to anon, authenticated using (is_active or public.hfd_has_role(array['admin']));
drop policy if exists "products_admin_all" on public.products;
create policy "products_admin_all" on public.products for all to authenticated
using (public.hfd_has_role(array['admin']))
with check (public.hfd_has_role(array['admin']));

-- Wishlist belongs to its owner; admins can support account management.
drop policy if exists "wishlist_owner_or_admin" on public.wishlist_items;
create policy "wishlist_owner_or_admin" on public.wishlist_items for all to authenticated
using (user_id = auth.uid() or public.hfd_has_role(array['admin']))
with check (user_id = auth.uid() or public.hfd_has_role(array['admin']));

-- Customers can create/read their own orders. Staff/admin can manage all orders.
drop policy if exists "orders_read_owner_or_staff" on public.orders;
create policy "orders_read_owner_or_staff" on public.orders for select to authenticated
using (user_id = auth.uid() or public.hfd_has_role(array['employee','admin']));
drop policy if exists "orders_create_owner" on public.orders;
create policy "orders_create_owner" on public.orders for insert to authenticated
with check (user_id = auth.uid());
drop policy if exists "orders_staff_update" on public.orders;
create policy "orders_staff_update" on public.orders for update to authenticated
using (public.hfd_has_role(array['employee','admin']))
with check (public.hfd_has_role(array['employee','admin']));

-- Order items follow visibility of their parent order.
drop policy if exists "order_items_read_owner_or_staff" on public.order_items;
create policy "order_items_read_owner_or_staff" on public.order_items for select to authenticated
using (exists (select 1 from public.orders o where o.id = order_id and (o.user_id = auth.uid() or public.hfd_has_role(array['employee','admin']))));
drop policy if exists "order_items_create_owner" on public.order_items;
create policy "order_items_create_owner" on public.order_items for insert to authenticated
with check (exists (select 1 from public.orders o where o.id = order_id and o.user_id = auth.uid()));

-- AI records are private to their owner (no staff access to private conversations/designs).
drop policy if exists "ai_designs_owner_all" on public.ai_designs;
create policy "ai_designs_owner_all" on public.ai_designs for all to authenticated
using (user_id = auth.uid()) with check (user_id = auth.uid());
drop policy if exists "ai_conversations_owner_all" on public.ai_conversations;
create policy "ai_conversations_owner_all" on public.ai_conversations for all to authenticated
using (user_id = auth.uid()) with check (user_id = auth.uid());
drop policy if exists "ai_messages_owner_all" on public.ai_messages;
create policy "ai_messages_owner_all" on public.ai_messages for all to authenticated
using (exists (select 1 from public.ai_conversations c where c.id = conversation_id and c.user_id = auth.uid()))
with check (exists (select 1 from public.ai_conversations c where c.id = conversation_id and c.user_id = auth.uid()));

-- Storage buckets: private customer AI files and publicly readable product images.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values
  ('hfd-ai-private', 'hfd-ai-private', false, 52428800, array['image/jpeg','image/png','image/webp','application/pdf','application/msword','application/vnd.openxmlformats-officedocument.wordprocessingml.document','application/vnd.ms-excel','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet']),
  ('hfd-product-media', 'hfd-product-media', true, 10485760, array['image/jpeg','image/png','image/webp'])
on conflict (id) do nothing;

drop policy if exists "hfd_ai_files_owner_read" on storage.objects;
create policy "hfd_ai_files_owner_read" on storage.objects for select to authenticated
using (bucket_id = 'hfd-ai-private' and (storage.foldername(name))[1] = auth.uid()::text);
drop policy if exists "hfd_ai_files_owner_upload" on storage.objects;
create policy "hfd_ai_files_owner_upload" on storage.objects for insert to authenticated
with check (bucket_id = 'hfd-ai-private' and (storage.foldername(name))[1] = auth.uid()::text);
drop policy if exists "hfd_ai_files_owner_update" on storage.objects;
create policy "hfd_ai_files_owner_update" on storage.objects for update to authenticated
using (bucket_id = 'hfd-ai-private' and (storage.foldername(name))[1] = auth.uid()::text)
with check (bucket_id = 'hfd-ai-private' and (storage.foldername(name))[1] = auth.uid()::text);
drop policy if exists "hfd_ai_files_owner_delete" on storage.objects;
create policy "hfd_ai_files_owner_delete" on storage.objects for delete to authenticated
using (bucket_id = 'hfd-ai-private' and (storage.foldername(name))[1] = auth.uid()::text);

drop policy if exists "hfd_product_media_public_read" on storage.objects;
create policy "hfd_product_media_public_read" on storage.objects for select to anon, authenticated
using (bucket_id = 'hfd-product-media');
drop policy if exists "hfd_product_media_admin_write" on storage.objects;
create policy "hfd_product_media_admin_write" on storage.objects for all to authenticated
using (bucket_id = 'hfd-product-media' and public.hfd_has_role(array['admin']))
with check (bucket_id = 'hfd-product-media' and public.hfd_has_role(array['admin']));

-- Owner setup: after creating your first account, run this manually once in SQL Editor:
-- update public.profiles set role = 'admin' where id = 'YOUR_AUTH_USER_UUID';


-- ===== 202612020001_storefront_admin.sql =====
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


-- ===== 202612030001_production_readiness.sql =====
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


-- ===== 202612040001_seed_hfd_catalogue.sql =====
-- Seed the original HFD 71-product catalogue into Supabase.
-- Run after 202612010001_initial_hfd_schema.sql.
-- Existing database records are deliberately preserved (ON CONFLICT DO NOTHING).
insert into public.products
  (id, name, description, category, price, currency, image_url, images, attributes, is_active)
values
('bed-aria', 'Aria Upholstered Bed', 'A softly upholstered bed frame that makes the bedroom feel calm and considered.', 'bedroom', 34700.0, 'EGP', 'images/products/bed-aria-1.jpg', '["images/products/bed-aria-1.jpg", "images/products/bed-aria-2.jpg", "images/products/bed-aria-3.jpg", "images/products/bed-aria-4.jpg", "images/products/bed-aria-5.jpg"]'::jsonb, '{"categoryName": "Bedroom", "colors": [{"name": "Natural", "hex": "#b99a75"}, {"name": "Warm White", "hex": "#e8e1d6"}], "sizes": ["Standard"], "subcategory": "bed", "fallbackImage": "https://images.unsplash.com/photo-1555041469-a586c61ea9bc?auto=format&fit=crop&w=1000&q=85", "fallbackImages": ["https://images.unsplash.com/photo-1616486338812-3dadae4b4ace?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1618221195710-dd6b41faaea6?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1600210492486-724fe5c67fb0?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1615874694520-474822394e73?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1567538096630-e0c55bd6374c?auto=format&fit=crop&w=1000&q=85"], "stock": 0, "is_featured": true}'::jsonb, true),
('nightstand-milo', 'Milo Bedside Table', 'Compact bedside storage with a refined, minimal profile.', 'bedroom', 6200.0, 'EGP', 'images/products/nightstand-milo-1.jpg', '["images/products/nightstand-milo-1.jpg", "images/products/nightstand-milo-2.jpg", "images/products/nightstand-milo-3.jpg", "images/products/nightstand-milo-4.jpg", "images/products/nightstand-milo-5.jpg"]'::jsonb, '{"categoryName": "Bedroom", "colors": [{"name": "Natural", "hex": "#b99a75"}, {"name": "Warm White", "hex": "#e8e1d6"}], "sizes": ["Standard"], "subcategory": "nightside", "fallbackImage": "https://images.unsplash.com/photo-1616486338812-3dadae4b4ace?auto=format&fit=crop&w=1000&q=85", "fallbackImages": ["https://images.unsplash.com/photo-1618221195710-dd6b41faaea6?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1600210492486-724fe5c67fb0?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1615874694520-474822394e73?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1567538096630-e0c55bd6374c?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1616486029423-aaa4789e8c9a?auto=format&fit=crop&w=1000&q=85"], "stock": 0, "is_featured": false}'::jsonb, true),
('wardrobe-line', 'Line Storage Wardrobe', 'A spacious wardrobe with a simple modern finish and practical storage.', 'bedroom', 42900.0, 'EGP', 'images/products/wardrobe-line-1.jpg', '["images/products/wardrobe-line-1.jpg", "images/products/wardrobe-line-2.jpg", "images/products/wardrobe-line-3.jpg", "images/products/wardrobe-line-4.jpg", "images/products/wardrobe-line-5.jpg"]'::jsonb, '{"categoryName": "Bedroom", "colors": [{"name": "Natural", "hex": "#b99a75"}, {"name": "Warm White", "hex": "#e8e1d6"}], "sizes": ["Standard"], "subcategory": "wardrobe", "fallbackImage": "https://images.unsplash.com/photo-1618221195710-dd6b41faaea6?auto=format&fit=crop&w=1000&q=85", "fallbackImages": ["https://images.unsplash.com/photo-1600210492486-724fe5c67fb0?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1615874694520-474822394e73?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1567538096630-e0c55bd6374c?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1616486029423-aaa4789e8c9a?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1499933374294-4584851497cc?auto=format&fit=crop&w=1000&q=85"], "stock": 0, "is_featured": false}'::jsonb, true),
('bed-nova', 'Nova Platform Bed', 'A low-profile platform bed with a warm wood frame and tailored proportions.', 'bedroom', 38900.0, 'EGP', 'images/products/bed-nova-1.svg', '["images/products/bed-nova-1.svg", "images/products/bed-nova-2.svg", "images/products/bed-nova-3.svg", "images/products/bed-nova-4.svg", "images/products/bed-nova-5.svg"]'::jsonb, '{"categoryName": "Bedroom", "colors": [{"name": "Natural", "hex": "#b99a75"}, {"name": "Warm White", "hex": "#e8e1d6"}], "sizes": ["Standard"], "subcategory": "bed", "fallbackImage": "https://images.unsplash.com/photo-1600210492486-724fe5c67fb0?auto=format&fit=crop&w=1000&q=85", "fallbackImages": ["https://images.unsplash.com/photo-1615874694520-474822394e73?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1567538096630-e0c55bd6374c?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1616486029423-aaa4789e8c9a?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1499933374294-4584851497cc?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1600607687939-ce8a6c25118c?auto=format&fit=crop&w=1000&q=85"], "stock": 0, "is_featured": false}'::jsonb, true),
('dresser-elm', 'Elm Six-Drawer Dresser', 'Generous drawer storage finished with understated hardware.', 'bedroom', 21800.0, 'EGP', 'images/products/dresser-elm-1.svg', '["images/products/dresser-elm-1.svg", "images/products/dresser-elm-2.svg", "images/products/dresser-elm-3.svg", "images/products/dresser-elm-4.svg", "images/products/dresser-elm-5.svg"]'::jsonb, '{"categoryName": "Bedroom", "colors": [{"name": "Natural", "hex": "#b99a75"}, {"name": "Warm White", "hex": "#e8e1d6"}], "sizes": ["Standard"], "subcategory": "dresser", "fallbackImage": "https://images.unsplash.com/photo-1615874694520-474822394e73?auto=format&fit=crop&w=1000&q=85", "fallbackImages": ["https://images.unsplash.com/photo-1567538096630-e0c55bd6374c?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1616486029423-aaa4789e8c9a?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1499933374294-4584851497cc?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1600607687939-ce8a6c25118c?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1505693416388-ac5ce068fe85?auto=format&fit=crop&w=1000&q=85"], "stock": 0, "is_featured": false}'::jsonb, true),
('nightstand-ora', 'Ora Floating Nightstand', 'A wall-mounted bedside piece that keeps essentials close and floors clear.', 'bedroom', 7800.0, 'EGP', 'images/products/nightstand-ora-1.svg', '["images/products/nightstand-ora-1.svg", "images/products/nightstand-ora-2.svg", "images/products/nightstand-ora-3.svg", "images/products/nightstand-ora-4.svg", "images/products/nightstand-ora-5.svg"]'::jsonb, '{"categoryName": "Bedroom", "colors": [{"name": "Natural", "hex": "#b99a75"}, {"name": "Warm White", "hex": "#e8e1d6"}], "sizes": ["Standard"], "subcategory": "nightside", "fallbackImage": "https://images.unsplash.com/photo-1567538096630-e0c55bd6374c?auto=format&fit=crop&w=1000&q=85", "fallbackImages": ["https://images.unsplash.com/photo-1616486029423-aaa4789e8c9a?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1499933374294-4584851497cc?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1600607687939-ce8a6c25118c?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1505693416388-ac5ce068fe85?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1600566753086-00f18fb6b3ea?auto=format&fit=crop&w=1000&q=85"], "stock": 0, "is_featured": false}'::jsonb, true),
('wardrobe-arc', 'Arc Sliding Wardrobe', 'A clean-lined sliding wardrobe designed for streamlined storage.', 'bedroom', 49600.0, 'EGP', 'images/products/wardrobe-arc-1.svg', '["images/products/wardrobe-arc-1.svg", "images/products/wardrobe-arc-2.svg", "images/products/wardrobe-arc-3.svg", "images/products/wardrobe-arc-4.svg", "images/products/wardrobe-arc-5.svg"]'::jsonb, '{"categoryName": "Bedroom", "colors": [{"name": "Natural", "hex": "#b99a75"}, {"name": "Warm White", "hex": "#e8e1d6"}], "sizes": ["Standard"], "subcategory": "wardrobe", "fallbackImage": "https://images.unsplash.com/photo-1616486029423-aaa4789e8c9a?auto=format&fit=crop&w=1000&q=85", "fallbackImages": ["https://images.unsplash.com/photo-1499933374294-4584851497cc?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1600607687939-ce8a6c25118c?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1505693416388-ac5ce068fe85?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1600566753086-00f18fb6b3ea?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1600607687920-4e2a09cf159d?auto=format&fit=crop&w=1000&q=85"], "stock": 0, "is_featured": false}'::jsonb, true),
('vanity-siena', 'Siena Dressing Vanity', 'A graceful dressing table with a practical drawer and generous surface.', 'bedroom', 16400.0, 'EGP', 'images/products/vanity-siena-1.svg', '["images/products/vanity-siena-1.svg", "images/products/vanity-siena-2.svg", "images/products/vanity-siena-3.svg", "images/products/vanity-siena-4.svg", "images/products/vanity-siena-5.svg"]'::jsonb, '{"categoryName": "Bedroom", "colors": [{"name": "Natural", "hex": "#b99a75"}, {"name": "Warm White", "hex": "#e8e1d6"}], "sizes": ["Standard"], "subcategory": "vanity", "fallbackImage": "https://images.unsplash.com/photo-1499933374294-4584851497cc?auto=format&fit=crop&w=1000&q=85", "fallbackImages": ["https://images.unsplash.com/photo-1600607687939-ce8a6c25118c?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1505693416388-ac5ce068fe85?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1600566753086-00f18fb6b3ea?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1600607687920-4e2a09cf159d?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1617806118233-18e1de247200?auto=format&fit=crop&w=1000&q=85"], "stock": 0, "is_featured": false}'::jsonb, true),
('bedside-pair-luca', 'Luca Bedside Pair', 'A coordinated pair of compact bedside tables in a natural finish.', 'bedroom', 11900.0, 'EGP', 'images/products/bedside-pair-luca-1.svg', '["images/products/bedside-pair-luca-1.svg", "images/products/bedside-pair-luca-2.svg", "images/products/bedside-pair-luca-3.svg", "images/products/bedside-pair-luca-4.svg", "images/products/bedside-pair-luca-5.svg"]'::jsonb, '{"categoryName": "Bedroom", "colors": [{"name": "Natural", "hex": "#b99a75"}, {"name": "Warm White", "hex": "#e8e1d6"}], "sizes": ["Standard"], "subcategory": "nightside", "fallbackImage": "https://images.unsplash.com/photo-1600607687939-ce8a6c25118c?auto=format&fit=crop&w=1000&q=85", "fallbackImages": ["https://images.unsplash.com/photo-1505693416388-ac5ce068fe85?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1600566753086-00f18fb6b3ea?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1600607687920-4e2a09cf159d?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1617806118233-18e1de247200?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1503602642458-232111445657?auto=format&fit=crop&w=1000&q=85"], "stock": 0, "is_featured": false}'::jsonb, true),
('chest-rio', 'Rio Tallboy Chest', 'Vertical storage with five roomy drawers and a compact footprint.', 'bedroom', 13900.0, 'EGP', 'images/products/chest-rio-1.svg', '["images/products/chest-rio-1.svg", "images/products/chest-rio-2.svg", "images/products/chest-rio-3.svg", "images/products/chest-rio-4.svg", "images/products/chest-rio-5.svg"]'::jsonb, '{"categoryName": "Bedroom", "colors": [{"name": "Natural", "hex": "#b99a75"}, {"name": "Warm White", "hex": "#e8e1d6"}], "sizes": ["Standard"], "subcategory": "dresser", "fallbackImage": "https://images.unsplash.com/photo-1505693416388-ac5ce068fe85?auto=format&fit=crop&w=1000&q=85", "fallbackImages": ["https://images.unsplash.com/photo-1600566753086-00f18fb6b3ea?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1600607687920-4e2a09cf159d?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1617806118233-18e1de247200?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1503602642458-232111445657?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1507473885765-e6ed057f782c?auto=format&fit=crop&w=1000&q=85"], "stock": 0, "is_featured": false}'::jsonb, true),
('bench-haven', 'Haven Bedroom Bench', 'An upholstered end-of-bed bench for a softer finishing touch.', 'bedroom', 8900.0, 'EGP', 'images/products/bench-haven-1.svg', '["images/products/bench-haven-1.svg", "images/products/bench-haven-2.svg", "images/products/bench-haven-3.svg", "images/products/bench-haven-4.svg", "images/products/bench-haven-5.svg"]'::jsonb, '{"categoryName": "Bedroom", "colors": [{"name": "Natural", "hex": "#b99a75"}, {"name": "Warm White", "hex": "#e8e1d6"}], "sizes": ["Standard"], "subcategory": "bench", "fallbackImage": "https://images.unsplash.com/photo-1600566753086-00f18fb6b3ea?auto=format&fit=crop&w=1000&q=85", "fallbackImages": ["https://images.unsplash.com/photo-1600607687920-4e2a09cf159d?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1617806118233-18e1de247200?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1503602642458-232111445657?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1507473885765-e6ed057f782c?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1578500494198-246f612d3b3d?auto=format&fit=crop&w=1000&q=85"], "stock": 0, "is_featured": false}'::jsonb, true),
('headboard-cloud', 'Cloud Upholstered Headboard', 'A softly padded headboard that brings comfort and quiet texture.', 'bedroom', 12700.0, 'EGP', 'images/products/headboard-cloud-1.svg', '["images/products/headboard-cloud-1.svg", "images/products/headboard-cloud-2.svg", "images/products/headboard-cloud-3.svg", "images/products/headboard-cloud-4.svg", "images/products/headboard-cloud-5.svg"]'::jsonb, '{"categoryName": "Bedroom", "colors": [{"name": "Natural", "hex": "#b99a75"}, {"name": "Warm White", "hex": "#e8e1d6"}], "sizes": ["Standard"], "subcategory": "bed", "fallbackImage": "https://images.unsplash.com/photo-1600607687920-4e2a09cf159d?auto=format&fit=crop&w=1000&q=85", "fallbackImages": ["https://images.unsplash.com/photo-1617806118233-18e1de247200?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1503602642458-232111445657?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1507473885765-e6ed057f782c?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1578500494198-246f612d3b3d?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1555041469-a586c61ea9bc?auto=format&fit=crop&w=1000&q=85"], "stock": 0, "is_featured": false}'::jsonb, true),
('sofa-luna', 'Luna Modular Sofa', 'A relaxed, contemporary sofa with generous proportions and soft textured upholstery.', 'living-room', 28900.0, 'EGP', 'images/products/sofa-luna-1.jpg', '["images/products/sofa-luna-1.jpg", "images/products/sofa-luna-2.jpg", "images/products/sofa-luna-3.jpg", "images/products/sofa-luna-4.jpg", "images/products/sofa-luna-5.jpg"]'::jsonb, '{"categoryName": "Living Room", "colors": [{"name": "Natural", "hex": "#b99a75"}, {"name": "Warm White", "hex": "#e8e1d6"}], "sizes": ["Standard"], "subcategory": "sofa", "fallbackImage": "https://images.unsplash.com/photo-1617806118233-18e1de247200?auto=format&fit=crop&w=1000&q=85", "fallbackImages": ["https://images.unsplash.com/photo-1503602642458-232111445657?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1507473885765-e6ed057f782c?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1578500494198-246f612d3b3d?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1555041469-a586c61ea9bc?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1616486338812-3dadae4b4ace?auto=format&fit=crop&w=1000&q=85"], "stock": 0, "is_featured": true}'::jsonb, true),
('chair-nova', 'Nova Accent Chair', 'A sculptural accent chair designed to bring warmth and character to your living space.', 'living-room', 12400.0, 'EGP', 'images/products/chair-nova-1.jpg', '["images/products/chair-nova-1.jpg", "images/products/chair-nova-2.jpg", "images/products/chair-nova-3.jpg", "images/products/chair-nova-4.jpg", "images/products/chair-nova-5.jpg"]'::jsonb, '{"categoryName": "Living Room", "colors": [{"name": "Natural", "hex": "#b99a75"}, {"name": "Warm White", "hex": "#e8e1d6"}], "sizes": ["Standard"], "subcategory": "chair", "fallbackImage": "https://images.unsplash.com/photo-1503602642458-232111445657?auto=format&fit=crop&w=1000&q=85", "fallbackImages": ["https://images.unsplash.com/photo-1507473885765-e6ed057f782c?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1578500494198-246f612d3b3d?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1555041469-a586c61ea9bc?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1616486338812-3dadae4b4ace?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1618221195710-dd6b41faaea6?auto=format&fit=crop&w=1000&q=85"], "stock": 0, "is_featured": true}'::jsonb, true),
('table-arc', 'Arc Coffee Table', 'A clean-lined coffee table with a warm wood finish and timeless silhouette.', 'living-room', 8900.0, 'EGP', 'images/products/table-arc-1.jpg', '["images/products/table-arc-1.jpg", "images/products/table-arc-2.jpg", "images/products/table-arc-3.jpg", "images/products/table-arc-4.jpg", "images/products/table-arc-5.jpg"]'::jsonb, '{"categoryName": "Living Room", "colors": [{"name": "Natural", "hex": "#b99a75"}, {"name": "Warm White", "hex": "#e8e1d6"}], "sizes": ["Standard"], "subcategory": "table", "fallbackImage": "https://images.unsplash.com/photo-1507473885765-e6ed057f782c?auto=format&fit=crop&w=1000&q=85", "fallbackImages": ["https://images.unsplash.com/photo-1578500494198-246f612d3b3d?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1555041469-a586c61ea9bc?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1616486338812-3dadae4b4ace?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1618221195710-dd6b41faaea6?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1600210492486-724fe5c67fb0?auto=format&fit=crop&w=1000&q=85"], "stock": 0, "is_featured": false}'::jsonb, true),
('sofa-cove', 'Cove Three-Seater Sofa', 'A welcoming three-seater with deep cushions and a softly rounded profile.', 'living-room', 36500.0, 'EGP', 'images/products/sofa-cove-1.svg', '["images/products/sofa-cove-1.svg", "images/products/sofa-cove-2.svg", "images/products/sofa-cove-3.svg", "images/products/sofa-cove-4.svg", "images/products/sofa-cove-5.svg"]'::jsonb, '{"categoryName": "Living Room", "colors": [{"name": "Natural", "hex": "#b99a75"}, {"name": "Warm White", "hex": "#e8e1d6"}], "sizes": ["Standard"], "subcategory": "sofa", "fallbackImage": "https://images.unsplash.com/photo-1578500494198-246f612d3b3d?auto=format&fit=crop&w=1000&q=85", "fallbackImages": ["https://images.unsplash.com/photo-1555041469-a586c61ea9bc?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1616486338812-3dadae4b4ace?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1618221195710-dd6b41faaea6?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1600210492486-724fe5c67fb0?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1615874694520-474822394e73?auto=format&fit=crop&w=1000&q=85"], "stock": 0, "is_featured": false}'::jsonb, true),
('sofa-marlow', 'Marlow Two-Seater Sofa', 'A compact sofa with tailored upholstery for smaller living spaces.', 'living-room', 29800.0, 'EGP', 'images/products/sofa-marlow-1.svg', '["images/products/sofa-marlow-1.svg", "images/products/sofa-marlow-2.svg", "images/products/sofa-marlow-3.svg", "images/products/sofa-marlow-4.svg", "images/products/sofa-marlow-5.svg"]'::jsonb, '{"categoryName": "Living Room", "colors": [{"name": "Natural", "hex": "#b99a75"}, {"name": "Warm White", "hex": "#e8e1d6"}], "sizes": ["Standard"], "subcategory": "sofa", "fallbackImage": "https://images.unsplash.com/photo-1555041469-a586c61ea9bc?auto=format&fit=crop&w=1000&q=85", "fallbackImages": ["https://images.unsplash.com/photo-1616486338812-3dadae4b4ace?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1618221195710-dd6b41faaea6?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1600210492486-724fe5c67fb0?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1615874694520-474822394e73?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1567538096630-e0c55bd6374c?auto=format&fit=crop&w=1000&q=85"], "stock": 0, "is_featured": false}'::jsonb, true),
('chair-ellis', 'Ellis Lounge Chair', 'A supportive lounge chair with a sculptural timber frame.', 'living-room', 15800.0, 'EGP', 'images/products/chair-ellis-1.svg', '["images/products/chair-ellis-1.svg", "images/products/chair-ellis-2.svg", "images/products/chair-ellis-3.svg", "images/products/chair-ellis-4.svg", "images/products/chair-ellis-5.svg"]'::jsonb, '{"categoryName": "Living Room", "colors": [{"name": "Natural", "hex": "#b99a75"}, {"name": "Warm White", "hex": "#e8e1d6"}], "sizes": ["Standard"], "subcategory": "chair", "fallbackImage": "https://images.unsplash.com/photo-1616486338812-3dadae4b4ace?auto=format&fit=crop&w=1000&q=85", "fallbackImages": ["https://images.unsplash.com/photo-1618221195710-dd6b41faaea6?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1600210492486-724fe5c67fb0?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1615874694520-474822394e73?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1567538096630-e0c55bd6374c?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1616486029423-aaa4789e8c9a?auto=format&fit=crop&w=1000&q=85"], "stock": 0, "is_featured": false}'::jsonb, true),
('chair-sora', 'Sora Swivel Chair', 'A softly curved swivel chair that adds flexible extra seating.', 'living-room', 17900.0, 'EGP', 'images/products/chair-sora-1.svg', '["images/products/chair-sora-1.svg", "images/products/chair-sora-2.svg", "images/products/chair-sora-3.svg", "images/products/chair-sora-4.svg", "images/products/chair-sora-5.svg"]'::jsonb, '{"categoryName": "Living Room", "colors": [{"name": "Natural", "hex": "#b99a75"}, {"name": "Warm White", "hex": "#e8e1d6"}], "sizes": ["Standard"], "subcategory": "chair", "fallbackImage": "https://images.unsplash.com/photo-1618221195710-dd6b41faaea6?auto=format&fit=crop&w=1000&q=85", "fallbackImages": ["https://images.unsplash.com/photo-1600210492486-724fe5c67fb0?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1615874694520-474822394e73?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1567538096630-e0c55bd6374c?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1616486029423-aaa4789e8c9a?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1499933374294-4584851497cc?auto=format&fit=crop&w=1000&q=85"], "stock": 0, "is_featured": false}'::jsonb, true),
('table-nest', 'Nest Side Table Set', 'Two nesting tables that offer flexible surfaces beside a sofa or chair.', 'living-room', 7600.0, 'EGP', 'images/products/table-nest-1.svg', '["images/products/table-nest-1.svg", "images/products/table-nest-2.svg", "images/products/table-nest-3.svg", "images/products/table-nest-4.svg", "images/products/table-nest-5.svg"]'::jsonb, '{"categoryName": "Living Room", "colors": [{"name": "Natural", "hex": "#b99a75"}, {"name": "Warm White", "hex": "#e8e1d6"}], "sizes": ["Standard"], "subcategory": "table", "fallbackImage": "https://images.unsplash.com/photo-1600210492486-724fe5c67fb0?auto=format&fit=crop&w=1000&q=85", "fallbackImages": ["https://images.unsplash.com/photo-1615874694520-474822394e73?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1567538096630-e0c55bd6374c?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1616486029423-aaa4789e8c9a?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1499933374294-4584851497cc?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1600607687939-ce8a6c25118c?auto=format&fit=crop&w=1000&q=85"], "stock": 0, "is_featured": false}'::jsonb, true),
('table-vale', 'Vale Round Coffee Table', 'A rounded coffee table with a calm, balanced silhouette.', 'living-room', 11200.0, 'EGP', 'images/products/table-vale-1.svg', '["images/products/table-vale-1.svg", "images/products/table-vale-2.svg", "images/products/table-vale-3.svg", "images/products/table-vale-4.svg", "images/products/table-vale-5.svg"]'::jsonb, '{"categoryName": "Living Room", "colors": [{"name": "Natural", "hex": "#b99a75"}, {"name": "Warm White", "hex": "#e8e1d6"}], "sizes": ["Standard"], "subcategory": "table", "fallbackImage": "https://images.unsplash.com/photo-1615874694520-474822394e73?auto=format&fit=crop&w=1000&q=85", "fallbackImages": ["https://images.unsplash.com/photo-1567538096630-e0c55bd6374c?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1616486029423-aaa4789e8c9a?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1499933374294-4584851497cc?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1600607687939-ce8a6c25118c?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1505693416388-ac5ce068fe85?auto=format&fit=crop&w=1000&q=85"], "stock": 0, "is_featured": false}'::jsonb, true),
('console-ash', 'Ash Media Console', 'A low storage console with concealed organization for everyday living.', 'living-room', 19700.0, 'EGP', 'images/products/console-ash-1.svg', '["images/products/console-ash-1.svg", "images/products/console-ash-2.svg", "images/products/console-ash-3.svg", "images/products/console-ash-4.svg", "images/products/console-ash-5.svg"]'::jsonb, '{"categoryName": "Living Room", "colors": [{"name": "Natural", "hex": "#b99a75"}, {"name": "Warm White", "hex": "#e8e1d6"}], "sizes": ["Standard"], "subcategory": "console", "fallbackImage": "https://images.unsplash.com/photo-1567538096630-e0c55bd6374c?auto=format&fit=crop&w=1000&q=85", "fallbackImages": ["https://images.unsplash.com/photo-1616486029423-aaa4789e8c9a?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1499933374294-4584851497cc?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1600607687939-ce8a6c25118c?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1505693416388-ac5ce068fe85?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1600566753086-00f18fb6b3ea?auto=format&fit=crop&w=1000&q=85"], "stock": 0, "is_featured": false}'::jsonb, true),
('ottoman-ivy', 'Ivy Upholstered Ottoman', 'A versatile upholstered ottoman for extra seating or a relaxed footrest.', 'living-room', 6900.0, 'EGP', 'images/products/ottoman-ivy-1.svg', '["images/products/ottoman-ivy-1.svg", "images/products/ottoman-ivy-2.svg", "images/products/ottoman-ivy-3.svg", "images/products/ottoman-ivy-4.svg", "images/products/ottoman-ivy-5.svg"]'::jsonb, '{"categoryName": "Living Room", "colors": [{"name": "Natural", "hex": "#b99a75"}, {"name": "Warm White", "hex": "#e8e1d6"}], "sizes": ["Standard"], "subcategory": "ottoman", "fallbackImage": "https://images.unsplash.com/photo-1616486029423-aaa4789e8c9a?auto=format&fit=crop&w=1000&q=85", "fallbackImages": ["https://images.unsplash.com/photo-1499933374294-4584851497cc?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1600607687939-ce8a6c25118c?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1505693416388-ac5ce068fe85?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1600566753086-00f18fb6b3ea?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1600607687920-4e2a09cf159d?auto=format&fit=crop&w=1000&q=85"], "stock": 0, "is_featured": false}'::jsonb, true),
('bench-rowan', 'Rowan Entry Bench', 'A simple bench with a warm finish for living rooms and entryways.', 'living-room', 9400.0, 'EGP', 'images/products/bench-rowan-1.svg', '["images/products/bench-rowan-1.svg", "images/products/bench-rowan-2.svg", "images/products/bench-rowan-3.svg", "images/products/bench-rowan-4.svg", "images/products/bench-rowan-5.svg"]'::jsonb, '{"categoryName": "Living Room", "colors": [{"name": "Natural", "hex": "#b99a75"}, {"name": "Warm White", "hex": "#e8e1d6"}], "sizes": ["Standard"], "subcategory": "bench", "fallbackImage": "https://images.unsplash.com/photo-1499933374294-4584851497cc?auto=format&fit=crop&w=1000&q=85", "fallbackImages": ["https://images.unsplash.com/photo-1600607687939-ce8a6c25118c?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1505693416388-ac5ce068fe85?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1600566753086-00f18fb6b3ea?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1600607687920-4e2a09cf159d?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1617806118233-18e1de247200?auto=format&fit=crop&w=1000&q=85"], "stock": 0, "is_featured": false}'::jsonb, true),
('shelf-frame', 'Frame Open Bookcase', 'An airy open bookcase for displaying books and collected objects.', 'living-room', 15400.0, 'EGP', 'images/products/shelf-frame-1.svg', '["images/products/shelf-frame-1.svg", "images/products/shelf-frame-2.svg", "images/products/shelf-frame-3.svg", "images/products/shelf-frame-4.svg", "images/products/shelf-frame-5.svg"]'::jsonb, '{"categoryName": "Living Room", "colors": [{"name": "Natural", "hex": "#b99a75"}, {"name": "Warm White", "hex": "#e8e1d6"}], "sizes": ["Standard"], "subcategory": "shelf", "fallbackImage": "https://images.unsplash.com/photo-1600607687939-ce8a6c25118c?auto=format&fit=crop&w=1000&q=85", "fallbackImages": ["https://images.unsplash.com/photo-1505693416388-ac5ce068fe85?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1600566753086-00f18fb6b3ea?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1600607687920-4e2a09cf159d?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1617806118233-18e1de247200?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1503602642458-232111445657?auto=format&fit=crop&w=1000&q=85"], "stock": 0, "is_featured": false}'::jsonb, true),
('cabinet-mira', 'Mira Display Cabinet', 'A glass-front cabinet that gives treasured pieces a considered home.', 'living-room', 24600.0, 'EGP', 'images/products/cabinet-mira-1.svg', '["images/products/cabinet-mira-1.svg", "images/products/cabinet-mira-2.svg", "images/products/cabinet-mira-3.svg", "images/products/cabinet-mira-4.svg", "images/products/cabinet-mira-5.svg"]'::jsonb, '{"categoryName": "Living Room", "colors": [{"name": "Natural", "hex": "#b99a75"}, {"name": "Warm White", "hex": "#e8e1d6"}], "sizes": ["Standard"], "subcategory": "cabinet", "fallbackImage": "https://images.unsplash.com/photo-1505693416388-ac5ce068fe85?auto=format&fit=crop&w=1000&q=85", "fallbackImages": ["https://images.unsplash.com/photo-1600566753086-00f18fb6b3ea?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1600607687920-4e2a09cf159d?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1617806118233-18e1de247200?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1503602642458-232111445657?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1507473885765-e6ed057f782c?auto=format&fit=crop&w=1000&q=85"], "stock": 0, "is_featured": false}'::jsonb, true),
('side-table-kai', 'Kai C-Shape Side Table', 'A compact C-shaped table that slides neatly beside a sofa.', 'living-room', 5400.0, 'EGP', 'images/products/side-table-kai-1.svg', '["images/products/side-table-kai-1.svg", "images/products/side-table-kai-2.svg", "images/products/side-table-kai-3.svg", "images/products/side-table-kai-4.svg", "images/products/side-table-kai-5.svg"]'::jsonb, '{"categoryName": "Living Room", "colors": [{"name": "Natural", "hex": "#b99a75"}, {"name": "Warm White", "hex": "#e8e1d6"}], "sizes": ["Standard"], "subcategory": "table", "fallbackImage": "https://images.unsplash.com/photo-1600566753086-00f18fb6b3ea?auto=format&fit=crop&w=1000&q=85", "fallbackImages": ["https://images.unsplash.com/photo-1600607687920-4e2a09cf159d?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1617806118233-18e1de247200?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1503602642458-232111445657?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1507473885765-e6ed057f782c?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1578500494198-246f612d3b3d?auto=format&fit=crop&w=1000&q=85"], "stock": 0, "is_featured": false}'::jsonb, true),
('table-eden', 'Eden Dining Table', 'A welcoming solid-look dining table made for everyday meals and long conversations.', 'dining-room', 23900.0, 'EGP', 'images/products/table-eden-1.svg', '["images/products/table-eden-1.svg", "images/products/table-eden-2.svg", "images/products/table-eden-3.svg", "images/products/table-eden-4.svg", "images/products/table-eden-5.svg"]'::jsonb, '{"categoryName": "Dining Room", "colors": [{"name": "Natural", "hex": "#b99a75"}, {"name": "Warm White", "hex": "#e8e1d6"}], "sizes": ["Standard"], "subcategory": "table", "fallbackImage": "https://images.unsplash.com/photo-1600607687920-4e2a09cf159d?auto=format&fit=crop&w=1000&q=85", "fallbackImages": ["https://images.unsplash.com/photo-1617806118233-18e1de247200?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1503602642458-232111445657?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1507473885765-e6ed057f782c?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1578500494198-246f612d3b3d?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1555041469-a586c61ea9bc?auto=format&fit=crop&w=1000&q=85"], "stock": 0, "is_featured": true}'::jsonb, true),
('chair-form', 'Form Dining Chair', 'A comfortable dining chair with a simple profile and supportive backrest.', 'dining-room', 4800.0, 'EGP', 'images/products/chair-form-1.svg', '["images/products/chair-form-1.svg", "images/products/chair-form-2.svg", "images/products/chair-form-3.svg", "images/products/chair-form-4.svg", "images/products/chair-form-5.svg"]'::jsonb, '{"categoryName": "Dining Room", "colors": [{"name": "Natural", "hex": "#b99a75"}, {"name": "Warm White", "hex": "#e8e1d6"}], "sizes": ["Standard"], "subcategory": "chair", "fallbackImage": "https://images.unsplash.com/photo-1617806118233-18e1de247200?auto=format&fit=crop&w=1000&q=85", "fallbackImages": ["https://images.unsplash.com/photo-1503602642458-232111445657?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1507473885765-e6ed057f782c?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1578500494198-246f612d3b3d?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1555041469-a586c61ea9bc?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1616486338812-3dadae4b4ace?auto=format&fit=crop&w=1000&q=85"], "stock": 0, "is_featured": false}'::jsonb, true),
('table-oliver', 'Oliver Extendable Dining Table', 'An adaptable dining table that extends when friends and family gather.', 'dining-room', 32900.0, 'EGP', 'images/products/table-oliver-1.svg', '["images/products/table-oliver-1.svg", "images/products/table-oliver-2.svg", "images/products/table-oliver-3.svg", "images/products/table-oliver-4.svg", "images/products/table-oliver-5.svg"]'::jsonb, '{"categoryName": "Dining Room", "colors": [{"name": "Natural", "hex": "#b99a75"}, {"name": "Warm White", "hex": "#e8e1d6"}], "sizes": ["Standard"], "subcategory": "table", "fallbackImage": "https://images.unsplash.com/photo-1503602642458-232111445657?auto=format&fit=crop&w=1000&q=85", "fallbackImages": ["https://images.unsplash.com/photo-1507473885765-e6ed057f782c?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1578500494198-246f612d3b3d?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1555041469-a586c61ea9bc?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1616486338812-3dadae4b4ace?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1618221195710-dd6b41faaea6?auto=format&fit=crop&w=1000&q=85"], "stock": 0, "is_featured": false}'::jsonb, true),
('chair-nord', 'Nord Upholstered Dining Chair', 'A softly upholstered dining chair with a refined timber frame.', 'dining-room', 6200.0, 'EGP', 'images/products/chair-nord-1.svg', '["images/products/chair-nord-1.svg", "images/products/chair-nord-2.svg", "images/products/chair-nord-3.svg", "images/products/chair-nord-4.svg", "images/products/chair-nord-5.svg"]'::jsonb, '{"categoryName": "Dining Room", "colors": [{"name": "Natural", "hex": "#b99a75"}, {"name": "Warm White", "hex": "#e8e1d6"}], "sizes": ["Standard"], "subcategory": "chair", "fallbackImage": "https://images.unsplash.com/photo-1507473885765-e6ed057f782c?auto=format&fit=crop&w=1000&q=85", "fallbackImages": ["https://images.unsplash.com/photo-1578500494198-246f612d3b3d?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1555041469-a586c61ea9bc?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1616486338812-3dadae4b4ace?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1618221195710-dd6b41faaea6?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1600210492486-724fe5c67fb0?auto=format&fit=crop&w=1000&q=85"], "stock": 0, "is_featured": false}'::jsonb, true),
('table-mesa', 'Mesa Round Dining Table', 'A round dining table that makes conversation feel easy and natural.', 'dining-room', 21400.0, 'EGP', 'images/products/table-mesa-1.svg', '["images/products/table-mesa-1.svg", "images/products/table-mesa-2.svg", "images/products/table-mesa-3.svg", "images/products/table-mesa-4.svg", "images/products/table-mesa-5.svg"]'::jsonb, '{"categoryName": "Dining Room", "colors": [{"name": "Natural", "hex": "#b99a75"}, {"name": "Warm White", "hex": "#e8e1d6"}], "sizes": ["Standard"], "subcategory": "table", "fallbackImage": "https://images.unsplash.com/photo-1578500494198-246f612d3b3d?auto=format&fit=crop&w=1000&q=85", "fallbackImages": ["https://images.unsplash.com/photo-1555041469-a586c61ea9bc?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1616486338812-3dadae4b4ace?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1618221195710-dd6b41faaea6?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1600210492486-724fe5c67fb0?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1615874694520-474822394e73?auto=format&fit=crop&w=1000&q=85"], "stock": 0, "is_featured": false}'::jsonb, true),
('chair-ada', 'Ada Wishbone Dining Chair', 'A light, timeless chair with an elegant curved back.', 'dining-room', 5700.0, 'EGP', 'images/products/chair-ada-1.svg', '["images/products/chair-ada-1.svg", "images/products/chair-ada-2.svg", "images/products/chair-ada-3.svg", "images/products/chair-ada-4.svg", "images/products/chair-ada-5.svg"]'::jsonb, '{"categoryName": "Dining Room", "colors": [{"name": "Natural", "hex": "#b99a75"}, {"name": "Warm White", "hex": "#e8e1d6"}], "sizes": ["Standard"], "subcategory": "chair", "fallbackImage": "https://images.unsplash.com/photo-1555041469-a586c61ea9bc?auto=format&fit=crop&w=1000&q=85", "fallbackImages": ["https://images.unsplash.com/photo-1616486338812-3dadae4b4ace?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1618221195710-dd6b41faaea6?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1600210492486-724fe5c67fb0?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1615874694520-474822394e73?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1567538096630-e0c55bd6374c?auto=format&fit=crop&w=1000&q=85"], "stock": 0, "is_featured": false}'::jsonb, true),
('sideboard-eden', 'Eden Dining Sideboard', 'Practical dining storage with a warm wood finish and clean lines.', 'dining-room', 18900.0, 'EGP', 'images/products/sideboard-eden-1.svg', '["images/products/sideboard-eden-1.svg", "images/products/sideboard-eden-2.svg", "images/products/sideboard-eden-3.svg", "images/products/sideboard-eden-4.svg", "images/products/sideboard-eden-5.svg"]'::jsonb, '{"categoryName": "Dining Room", "colors": [{"name": "Natural", "hex": "#b99a75"}, {"name": "Warm White", "hex": "#e8e1d6"}], "sizes": ["Standard"], "subcategory": "sideboard", "fallbackImage": "https://images.unsplash.com/photo-1616486338812-3dadae4b4ace?auto=format&fit=crop&w=1000&q=85", "fallbackImages": ["https://images.unsplash.com/photo-1618221195710-dd6b41faaea6?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1600210492486-724fe5c67fb0?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1615874694520-474822394e73?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1567538096630-e0c55bd6374c?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1616486029423-aaa4789e8c9a?auto=format&fit=crop&w=1000&q=85"], "stock": 0, "is_featured": false}'::jsonb, true),
('bar-cart-lino', 'Lino Serving Trolley', 'A mobile serving trolley for hosting and everyday organization.', 'dining-room', 8700.0, 'EGP', 'images/products/bar-cart-lino-1.svg', '["images/products/bar-cart-lino-1.svg", "images/products/bar-cart-lino-2.svg", "images/products/bar-cart-lino-3.svg", "images/products/bar-cart-lino-4.svg", "images/products/bar-cart-lino-5.svg"]'::jsonb, '{"categoryName": "Dining Room", "colors": [{"name": "Natural", "hex": "#b99a75"}, {"name": "Warm White", "hex": "#e8e1d6"}], "sizes": ["Standard"], "subcategory": "cart", "fallbackImage": "https://images.unsplash.com/photo-1618221195710-dd6b41faaea6?auto=format&fit=crop&w=1000&q=85", "fallbackImages": ["https://images.unsplash.com/photo-1600210492486-724fe5c67fb0?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1615874694520-474822394e73?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1567538096630-e0c55bd6374c?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1616486029423-aaa4789e8c9a?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1499933374294-4584851497cc?auto=format&fit=crop&w=1000&q=85"], "stock": 0, "is_featured": false}'::jsonb, true),
('bench-dine', 'Gather Dining Bench', 'A versatile dining bench that pairs beautifully with a family table.', 'dining-room', 9900.0, 'EGP', 'images/products/bench-dine-1.svg', '["images/products/bench-dine-1.svg", "images/products/bench-dine-2.svg", "images/products/bench-dine-3.svg", "images/products/bench-dine-4.svg", "images/products/bench-dine-5.svg"]'::jsonb, '{"categoryName": "Dining Room", "colors": [{"name": "Natural", "hex": "#b99a75"}, {"name": "Warm White", "hex": "#e8e1d6"}], "sizes": ["Standard"], "subcategory": "bench", "fallbackImage": "https://images.unsplash.com/photo-1600210492486-724fe5c67fb0?auto=format&fit=crop&w=1000&q=85", "fallbackImages": ["https://images.unsplash.com/photo-1615874694520-474822394e73?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1567538096630-e0c55bd6374c?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1616486029423-aaa4789e8c9a?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1499933374294-4584851497cc?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1600607687939-ce8a6c25118c?auto=format&fit=crop&w=1000&q=85"], "stock": 0, "is_featured": false}'::jsonb, true),
('cabinet-wren', 'Wren Glassware Cabinet', 'A compact cabinet for glassware, table linens and dining essentials.', 'dining-room', 22300.0, 'EGP', 'images/products/cabinet-wren-1.svg', '["images/products/cabinet-wren-1.svg", "images/products/cabinet-wren-2.svg", "images/products/cabinet-wren-3.svg", "images/products/cabinet-wren-4.svg", "images/products/cabinet-wren-5.svg"]'::jsonb, '{"categoryName": "Dining Room", "colors": [{"name": "Natural", "hex": "#b99a75"}, {"name": "Warm White", "hex": "#e8e1d6"}], "sizes": ["Standard"], "subcategory": "cabinet", "fallbackImage": "https://images.unsplash.com/photo-1615874694520-474822394e73?auto=format&fit=crop&w=1000&q=85", "fallbackImages": ["https://images.unsplash.com/photo-1567538096630-e0c55bd6374c?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1616486029423-aaa4789e8c9a?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1499933374294-4584851497cc?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1600607687939-ce8a6c25118c?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1505693416388-ac5ce068fe85?auto=format&fit=crop&w=1000&q=85"], "stock": 0, "is_featured": false}'::jsonb, true),
('pendant-orbit', 'Orbit Pendant Light', 'A softly diffused pendant that creates a warm focal point above a table.', 'lighting', 5600.0, 'EGP', 'images/products/pendant-orbit-1.svg', '["images/products/pendant-orbit-1.svg", "images/products/pendant-orbit-2.svg", "images/products/pendant-orbit-3.svg", "images/products/pendant-orbit-4.svg", "images/products/pendant-orbit-5.svg"]'::jsonb, '{"categoryName": "Lighting", "colors": [{"name": "Natural", "hex": "#b99a75"}, {"name": "Warm White", "hex": "#e8e1d6"}], "sizes": ["Standard"], "subcategory": "pendant", "fallbackImage": "https://images.unsplash.com/photo-1567538096630-e0c55bd6374c?auto=format&fit=crop&w=1000&q=85", "fallbackImages": ["https://images.unsplash.com/photo-1616486029423-aaa4789e8c9a?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1499933374294-4584851497cc?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1600607687939-ce8a6c25118c?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1505693416388-ac5ce068fe85?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1600566753086-00f18fb6b3ea?auto=format&fit=crop&w=1000&q=85"], "stock": 0, "is_featured": true}'::jsonb, true),
('floor-lamp-arc', 'Arc Floor Lamp', 'A graceful floor lamp that brings focused light to a reading corner.', 'lighting', 7400.0, 'EGP', 'images/products/floor-lamp-arc-1.svg', '["images/products/floor-lamp-arc-1.svg", "images/products/floor-lamp-arc-2.svg", "images/products/floor-lamp-arc-3.svg", "images/products/floor-lamp-arc-4.svg", "images/products/floor-lamp-arc-5.svg"]'::jsonb, '{"categoryName": "Lighting", "colors": [{"name": "Natural", "hex": "#b99a75"}, {"name": "Warm White", "hex": "#e8e1d6"}], "sizes": ["Standard"], "subcategory": "lamp", "fallbackImage": "https://images.unsplash.com/photo-1616486029423-aaa4789e8c9a?auto=format&fit=crop&w=1000&q=85", "fallbackImages": ["https://images.unsplash.com/photo-1499933374294-4584851497cc?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1600607687939-ce8a6c25118c?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1505693416388-ac5ce068fe85?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1600566753086-00f18fb6b3ea?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1600607687920-4e2a09cf159d?auto=format&fit=crop&w=1000&q=85"], "stock": 0, "is_featured": false}'::jsonb, true),
('pendant-luma', 'Luma Glass Pendant', 'A glass pendant with a delicate silhouette and inviting glow.', 'lighting', 6900.0, 'EGP', 'images/products/pendant-luma-1.svg', '["images/products/pendant-luma-1.svg", "images/products/pendant-luma-2.svg", "images/products/pendant-luma-3.svg", "images/products/pendant-luma-4.svg", "images/products/pendant-luma-5.svg"]'::jsonb, '{"categoryName": "Lighting", "colors": [{"name": "Natural", "hex": "#b99a75"}, {"name": "Warm White", "hex": "#e8e1d6"}], "sizes": ["Standard"], "subcategory": "pendant", "fallbackImage": "https://images.unsplash.com/photo-1499933374294-4584851497cc?auto=format&fit=crop&w=1000&q=85", "fallbackImages": ["https://images.unsplash.com/photo-1600607687939-ce8a6c25118c?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1505693416388-ac5ce068fe85?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1600566753086-00f18fb6b3ea?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1600607687920-4e2a09cf159d?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1617806118233-18e1de247200?auto=format&fit=crop&w=1000&q=85"], "stock": 0, "is_featured": false}'::jsonb, true),
('lamp-nova', 'Nova Table Lamp', 'A compact table lamp with a sculptural base and warm ambient light.', 'lighting', 4200.0, 'EGP', 'images/products/lamp-nova-1.svg', '["images/products/lamp-nova-1.svg", "images/products/lamp-nova-2.svg", "images/products/lamp-nova-3.svg", "images/products/lamp-nova-4.svg", "images/products/lamp-nova-5.svg"]'::jsonb, '{"categoryName": "Lighting", "colors": [{"name": "Natural", "hex": "#b99a75"}, {"name": "Warm White", "hex": "#e8e1d6"}], "sizes": ["Standard"], "subcategory": "lamp", "fallbackImage": "https://images.unsplash.com/photo-1600607687939-ce8a6c25118c?auto=format&fit=crop&w=1000&q=85", "fallbackImages": ["https://images.unsplash.com/photo-1505693416388-ac5ce068fe85?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1600566753086-00f18fb6b3ea?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1600607687920-4e2a09cf159d?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1617806118233-18e1de247200?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1503602642458-232111445657?auto=format&fit=crop&w=1000&q=85"], "stock": 0, "is_featured": false}'::jsonb, true),
('sconce-line', 'Line Wall Sconce', 'A minimal wall light for softly layered illumination.', 'lighting', 3800.0, 'EGP', 'images/products/sconce-line-1.svg', '["images/products/sconce-line-1.svg", "images/products/sconce-line-2.svg", "images/products/sconce-line-3.svg", "images/products/sconce-line-4.svg", "images/products/sconce-line-5.svg"]'::jsonb, '{"categoryName": "Lighting", "colors": [{"name": "Natural", "hex": "#b99a75"}, {"name": "Warm White", "hex": "#e8e1d6"}], "sizes": ["Standard"], "subcategory": "sconce", "fallbackImage": "https://images.unsplash.com/photo-1505693416388-ac5ce068fe85?auto=format&fit=crop&w=1000&q=85", "fallbackImages": ["https://images.unsplash.com/photo-1600566753086-00f18fb6b3ea?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1600607687920-4e2a09cf159d?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1617806118233-18e1de247200?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1503602642458-232111445657?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1507473885765-e6ed057f782c?auto=format&fit=crop&w=1000&q=85"], "stock": 0, "is_featured": false}'::jsonb, true),
('floor-lamp-ember', 'Ember Tripod Floor Lamp', 'A tripod floor lamp that adds warmth and height to a living space.', 'lighting', 8900.0, 'EGP', 'images/products/floor-lamp-ember-1.svg', '["images/products/floor-lamp-ember-1.svg", "images/products/floor-lamp-ember-2.svg", "images/products/floor-lamp-ember-3.svg", "images/products/floor-lamp-ember-4.svg", "images/products/floor-lamp-ember-5.svg"]'::jsonb, '{"categoryName": "Lighting", "colors": [{"name": "Natural", "hex": "#b99a75"}, {"name": "Warm White", "hex": "#e8e1d6"}], "sizes": ["Standard"], "subcategory": "lamp", "fallbackImage": "https://images.unsplash.com/photo-1600566753086-00f18fb6b3ea?auto=format&fit=crop&w=1000&q=85", "fallbackImages": ["https://images.unsplash.com/photo-1600607687920-4e2a09cf159d?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1617806118233-18e1de247200?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1503602642458-232111445657?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1507473885765-e6ed057f782c?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1578500494198-246f612d3b3d?auto=format&fit=crop&w=1000&q=85"], "stock": 0, "is_featured": false}'::jsonb, true),
('chandelier-aria', 'Aria Linear Chandelier', 'A refined linear chandelier suited to dining tables and open spaces.', 'lighting', 12900.0, 'EGP', 'images/products/chandelier-aria-1.svg', '["images/products/chandelier-aria-1.svg", "images/products/chandelier-aria-2.svg", "images/products/chandelier-aria-3.svg", "images/products/chandelier-aria-4.svg", "images/products/chandelier-aria-5.svg"]'::jsonb, '{"categoryName": "Lighting", "colors": [{"name": "Natural", "hex": "#b99a75"}, {"name": "Warm White", "hex": "#e8e1d6"}], "sizes": ["Standard"], "subcategory": "chandelier", "fallbackImage": "https://images.unsplash.com/photo-1600607687920-4e2a09cf159d?auto=format&fit=crop&w=1000&q=85", "fallbackImages": ["https://images.unsplash.com/photo-1617806118233-18e1de247200?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1503602642458-232111445657?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1507473885765-e6ed057f782c?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1578500494198-246f612d3b3d?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1555041469-a586c61ea9bc?auto=format&fit=crop&w=1000&q=85"], "stock": 0, "is_featured": false}'::jsonb, true),
('lamp-stone', 'Stone Ceramic Lamp', 'A tactile ceramic lamp with a calm, understated presence.', 'lighting', 5100.0, 'EGP', 'images/products/lamp-stone-1.svg', '["images/products/lamp-stone-1.svg", "images/products/lamp-stone-2.svg", "images/products/lamp-stone-3.svg", "images/products/lamp-stone-4.svg", "images/products/lamp-stone-5.svg"]'::jsonb, '{"categoryName": "Lighting", "colors": [{"name": "Natural", "hex": "#b99a75"}, {"name": "Warm White", "hex": "#e8e1d6"}], "sizes": ["Standard"], "subcategory": "lamp", "fallbackImage": "https://images.unsplash.com/photo-1617806118233-18e1de247200?auto=format&fit=crop&w=1000&q=85", "fallbackImages": ["https://images.unsplash.com/photo-1503602642458-232111445657?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1507473885765-e6ed057f782c?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1578500494198-246f612d3b3d?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1555041469-a586c61ea9bc?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1616486338812-3dadae4b4ace?auto=format&fit=crop&w=1000&q=85"], "stock": 0, "is_featured": false}'::jsonb, true),
('vase-sculpt', 'Sculpt Ceramic Vase', 'A sculptural ceramic vase that brings an artful accent to shelves and tables.', 'accessories', 1450.0, 'EGP', 'images/products/vase-sculpt-1.svg', '["images/products/vase-sculpt-1.svg", "images/products/vase-sculpt-2.svg", "images/products/vase-sculpt-3.svg", "images/products/vase-sculpt-4.svg", "images/products/vase-sculpt-5.svg"]'::jsonb, '{"categoryName": "Accessories", "colors": [{"name": "Natural", "hex": "#b99a75"}, {"name": "Warm White", "hex": "#e8e1d6"}], "sizes": ["Standard"], "subcategory": "vase", "fallbackImage": "https://images.unsplash.com/photo-1503602642458-232111445657?auto=format&fit=crop&w=1000&q=85", "fallbackImages": ["https://images.unsplash.com/photo-1507473885765-e6ed057f782c?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1578500494198-246f612d3b3d?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1555041469-a586c61ea9bc?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1616486338812-3dadae4b4ace?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1618221195710-dd6b41faaea6?auto=format&fit=crop&w=1000&q=85"], "stock": 0, "is_featured": true}'::jsonb, true),
('tray-ella', 'Ella Decorative Tray', 'A versatile tray for organizing small essentials or styling a coffee table.', 'accessories', 1250.0, 'EGP', 'images/products/tray-ella-1.svg', '["images/products/tray-ella-1.svg", "images/products/tray-ella-2.svg", "images/products/tray-ella-3.svg", "images/products/tray-ella-4.svg", "images/products/tray-ella-5.svg"]'::jsonb, '{"categoryName": "Accessories", "colors": [{"name": "Natural", "hex": "#b99a75"}, {"name": "Warm White", "hex": "#e8e1d6"}], "sizes": ["Standard"], "subcategory": "tray", "fallbackImage": "https://images.unsplash.com/photo-1507473885765-e6ed057f782c?auto=format&fit=crop&w=1000&q=85", "fallbackImages": ["https://images.unsplash.com/photo-1578500494198-246f612d3b3d?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1555041469-a586c61ea9bc?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1616486338812-3dadae4b4ace?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1618221195710-dd6b41faaea6?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1600210492486-724fe5c67fb0?auto=format&fit=crop&w=1000&q=85"], "stock": 0, "is_featured": false}'::jsonb, true),
('bowl-ora', 'Ora Stoneware Bowl', 'A tactile stoneware bowl for a quiet decorative accent.', 'accessories', 980.0, 'EGP', 'images/products/bowl-ora-1.svg', '["images/products/bowl-ora-1.svg", "images/products/bowl-ora-2.svg", "images/products/bowl-ora-3.svg", "images/products/bowl-ora-4.svg", "images/products/bowl-ora-5.svg"]'::jsonb, '{"categoryName": "Accessories", "colors": [{"name": "Natural", "hex": "#b99a75"}, {"name": "Warm White", "hex": "#e8e1d6"}], "sizes": ["Standard"], "subcategory": "bowl", "fallbackImage": "https://images.unsplash.com/photo-1578500494198-246f612d3b3d?auto=format&fit=crop&w=1000&q=85", "fallbackImages": ["https://images.unsplash.com/photo-1555041469-a586c61ea9bc?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1616486338812-3dadae4b4ace?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1618221195710-dd6b41faaea6?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1600210492486-724fe5c67fb0?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1615874694520-474822394e73?auto=format&fit=crop&w=1000&q=85"], "stock": 0, "is_featured": false}'::jsonb, true),
('cushion-milo', 'Milo Textured Cushion', 'A soft textured cushion that layers comfort and subtle color.', 'accessories', 1150.0, 'EGP', 'images/products/cushion-milo-1.svg', '["images/products/cushion-milo-1.svg", "images/products/cushion-milo-2.svg", "images/products/cushion-milo-3.svg", "images/products/cushion-milo-4.svg", "images/products/cushion-milo-5.svg"]'::jsonb, '{"categoryName": "Accessories", "colors": [{"name": "Natural", "hex": "#b99a75"}, {"name": "Warm White", "hex": "#e8e1d6"}], "sizes": ["Standard"], "subcategory": "cushion", "fallbackImage": "https://images.unsplash.com/photo-1555041469-a586c61ea9bc?auto=format&fit=crop&w=1000&q=85", "fallbackImages": ["https://images.unsplash.com/photo-1616486338812-3dadae4b4ace?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1618221195710-dd6b41faaea6?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1600210492486-724fe5c67fb0?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1615874694520-474822394e73?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1567538096630-e0c55bd6374c?auto=format&fit=crop&w=1000&q=85"], "stock": 0, "is_featured": false}'::jsonb, true),
('throw-sand', 'Sand Woven Throw', 'A cozy woven throw for adding warmth to a sofa or bedroom.', 'accessories', 2350.0, 'EGP', 'images/products/throw-sand-1.svg', '["images/products/throw-sand-1.svg", "images/products/throw-sand-2.svg", "images/products/throw-sand-3.svg", "images/products/throw-sand-4.svg", "images/products/throw-sand-5.svg"]'::jsonb, '{"categoryName": "Accessories", "colors": [{"name": "Natural", "hex": "#b99a75"}, {"name": "Warm White", "hex": "#e8e1d6"}], "sizes": ["Standard"], "subcategory": "throw", "fallbackImage": "https://images.unsplash.com/photo-1616486338812-3dadae4b4ace?auto=format&fit=crop&w=1000&q=85", "fallbackImages": ["https://images.unsplash.com/photo-1618221195710-dd6b41faaea6?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1600210492486-724fe5c67fb0?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1615874694520-474822394e73?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1567538096630-e0c55bd6374c?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1616486029423-aaa4789e8c9a?auto=format&fit=crop&w=1000&q=85"], "stock": 0, "is_featured": false}'::jsonb, true),
('bookend-arc', 'Arc Marble Bookends', 'A pair of sculptural bookends in a timeless stone finish.', 'accessories', 1850.0, 'EGP', 'images/products/bookend-arc-1.svg', '["images/products/bookend-arc-1.svg", "images/products/bookend-arc-2.svg", "images/products/bookend-arc-3.svg", "images/products/bookend-arc-4.svg", "images/products/bookend-arc-5.svg"]'::jsonb, '{"categoryName": "Accessories", "colors": [{"name": "Natural", "hex": "#b99a75"}, {"name": "Warm White", "hex": "#e8e1d6"}], "sizes": ["Standard"], "subcategory": "decor", "fallbackImage": "https://images.unsplash.com/photo-1618221195710-dd6b41faaea6?auto=format&fit=crop&w=1000&q=85", "fallbackImages": ["https://images.unsplash.com/photo-1600210492486-724fe5c67fb0?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1615874694520-474822394e73?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1567538096630-e0c55bd6374c?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1616486029423-aaa4789e8c9a?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1499933374294-4584851497cc?auto=format&fit=crop&w=1000&q=85"], "stock": 0, "is_featured": false}'::jsonb, true),
('planter-rio', 'Rio Ceramic Planter', 'A simple ceramic planter for bringing greenery indoors.', 'accessories', 1350.0, 'EGP', 'images/products/planter-rio-1.svg', '["images/products/planter-rio-1.svg", "images/products/planter-rio-2.svg", "images/products/planter-rio-3.svg", "images/products/planter-rio-4.svg", "images/products/planter-rio-5.svg"]'::jsonb, '{"categoryName": "Accessories", "colors": [{"name": "Natural", "hex": "#b99a75"}, {"name": "Warm White", "hex": "#e8e1d6"}], "sizes": ["Standard"], "subcategory": "planter", "fallbackImage": "https://images.unsplash.com/photo-1600210492486-724fe5c67fb0?auto=format&fit=crop&w=1000&q=85", "fallbackImages": ["https://images.unsplash.com/photo-1615874694520-474822394e73?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1567538096630-e0c55bd6374c?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1616486029423-aaa4789e8c9a?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1499933374294-4584851497cc?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1600607687939-ce8a6c25118c?auto=format&fit=crop&w=1000&q=85"], "stock": 0, "is_featured": false}'::jsonb, true),
('clock-form', 'Form Mantel Clock', 'A minimal clock with a considered silhouette and easy-to-read face.', 'accessories', 2100.0, 'EGP', 'images/products/clock-form-1.svg', '["images/products/clock-form-1.svg", "images/products/clock-form-2.svg", "images/products/clock-form-3.svg", "images/products/clock-form-4.svg", "images/products/clock-form-5.svg"]'::jsonb, '{"categoryName": "Accessories", "colors": [{"name": "Natural", "hex": "#b99a75"}, {"name": "Warm White", "hex": "#e8e1d6"}], "sizes": ["Standard"], "subcategory": "clock", "fallbackImage": "https://images.unsplash.com/photo-1615874694520-474822394e73?auto=format&fit=crop&w=1000&q=85", "fallbackImages": ["https://images.unsplash.com/photo-1567538096630-e0c55bd6374c?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1616486029423-aaa4789e8c9a?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1499933374294-4584851497cc?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1600607687939-ce8a6c25118c?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1505693416388-ac5ce068fe85?auto=format&fit=crop&w=1000&q=85"], "stock": 0, "is_featured": false}'::jsonb, true),
('candle-holder-aya', 'Aya Candle Holder Set', 'A pair of candle holders that add a soft glow to dining and living spaces.', 'accessories', 1600.0, 'EGP', 'images/products/candle-holder-aya-1.svg', '["images/products/candle-holder-aya-1.svg", "images/products/candle-holder-aya-2.svg", "images/products/candle-holder-aya-3.svg", "images/products/candle-holder-aya-4.svg", "images/products/candle-holder-aya-5.svg"]'::jsonb, '{"categoryName": "Accessories", "colors": [{"name": "Natural", "hex": "#b99a75"}, {"name": "Warm White", "hex": "#e8e1d6"}], "sizes": ["Standard"], "subcategory": "decor", "fallbackImage": "https://images.unsplash.com/photo-1567538096630-e0c55bd6374c?auto=format&fit=crop&w=1000&q=85", "fallbackImages": ["https://images.unsplash.com/photo-1616486029423-aaa4789e8c9a?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1499933374294-4584851497cc?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1600607687939-ce8a6c25118c?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1505693416388-ac5ce068fe85?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1600566753086-00f18fb6b3ea?auto=format&fit=crop&w=1000&q=85"], "stock": 0, "is_featured": false}'::jsonb, true),
('basket-linen', 'Linen Storage Basket', 'A woven basket for keeping everyday items neatly tucked away.', 'accessories', 1750.0, 'EGP', 'images/products/basket-linen-1.svg', '["images/products/basket-linen-1.svg", "images/products/basket-linen-2.svg", "images/products/basket-linen-3.svg", "images/products/basket-linen-4.svg", "images/products/basket-linen-5.svg"]'::jsonb, '{"categoryName": "Accessories", "colors": [{"name": "Natural", "hex": "#b99a75"}, {"name": "Warm White", "hex": "#e8e1d6"}], "sizes": ["Standard"], "subcategory": "basket", "fallbackImage": "https://images.unsplash.com/photo-1616486029423-aaa4789e8c9a?auto=format&fit=crop&w=1000&q=85", "fallbackImages": ["https://images.unsplash.com/photo-1499933374294-4584851497cc?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1600607687939-ce8a6c25118c?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1505693416388-ac5ce068fe85?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1600566753086-00f18fb6b3ea?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1600607687920-4e2a09cf159d?auto=format&fit=crop&w=1000&q=85"], "stock": 0, "is_featured": false}'::jsonb, true),
('sculpture-vale', 'Vale Abstract Sculpture', 'A small sculptural object that adds character to a console or shelf.', 'accessories', 2950.0, 'EGP', 'images/products/sculpture-vale-1.svg', '["images/products/sculpture-vale-1.svg", "images/products/sculpture-vale-2.svg", "images/products/sculpture-vale-3.svg", "images/products/sculpture-vale-4.svg", "images/products/sculpture-vale-5.svg"]'::jsonb, '{"categoryName": "Accessories", "colors": [{"name": "Natural", "hex": "#b99a75"}, {"name": "Warm White", "hex": "#e8e1d6"}], "sizes": ["Standard"], "subcategory": "decor", "fallbackImage": "https://images.unsplash.com/photo-1499933374294-4584851497cc?auto=format&fit=crop&w=1000&q=85", "fallbackImages": ["https://images.unsplash.com/photo-1600607687939-ce8a6c25118c?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1505693416388-ac5ce068fe85?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1600566753086-00f18fb6b3ea?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1600607687920-4e2a09cf159d?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1617806118233-18e1de247200?auto=format&fit=crop&w=1000&q=85"], "stock": 0, "is_featured": false}'::jsonb, true),
('mirror-tray', 'Halo Accent Tray', 'A reflective accent tray for styling a dresser or bedside table.', 'accessories', 1450.0, 'EGP', 'images/products/mirror-tray-1.svg', '["images/products/mirror-tray-1.svg", "images/products/mirror-tray-2.svg", "images/products/mirror-tray-3.svg", "images/products/mirror-tray-4.svg", "images/products/mirror-tray-5.svg"]'::jsonb, '{"categoryName": "Accessories", "colors": [{"name": "Natural", "hex": "#b99a75"}, {"name": "Warm White", "hex": "#e8e1d6"}], "sizes": ["Standard"], "subcategory": "tray", "fallbackImage": "https://images.unsplash.com/photo-1600607687939-ce8a6c25118c?auto=format&fit=crop&w=1000&q=85", "fallbackImages": ["https://images.unsplash.com/photo-1505693416388-ac5ce068fe85?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1600566753086-00f18fb6b3ea?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1600607687920-4e2a09cf159d?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1617806118233-18e1de247200?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1503602642458-232111445657?auto=format&fit=crop&w=1000&q=85"], "stock": 0, "is_featured": false}'::jsonb, true),
('tv-unit-nova', 'Nova Floating TV Unit', 'A wall-mounted media unit with streamlined storage and a contemporary finish.', 'tv-units', 18900.0, 'EGP', 'images/products/tv-unit-nova-1.jpg', '["images/products/tv-unit-nova-1.jpg", "images/products/tv-unit-nova-2.jpg", "images/products/tv-unit-nova-3.jpg", "images/products/tv-unit-nova-4.jpg", "images/products/tv-unit-nova-5.jpg"]'::jsonb, '{"categoryName": "TV Units", "colors": [{"name": "Natural", "hex": "#b99a75"}, {"name": "Warm White", "hex": "#e8e1d6"}], "sizes": ["Standard"], "subcategory": "tv", "fallbackImage": "https://images.unsplash.com/photo-1505693416388-ac5ce068fe85?auto=format&fit=crop&w=1000&q=85", "fallbackImages": ["https://images.unsplash.com/photo-1600566753086-00f18fb6b3ea?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1600607687920-4e2a09cf159d?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1617806118233-18e1de247200?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1503602642458-232111445657?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1507473885765-e6ed057f782c?auto=format&fit=crop&w=1000&q=85"], "stock": 0, "is_featured": true}'::jsonb, true),
('tv-unit-line', 'Line Media Console', 'A refined media console with generous storage and a clean horizontal profile.', 'tv-units', 22400.0, 'EGP', 'images/products/tv-unit-line-1.svg', '["images/products/tv-unit-line-1.svg", "images/products/tv-unit-line-2.svg", "images/products/tv-unit-line-3.svg", "images/products/tv-unit-line-4.svg", "images/products/tv-unit-line-5.svg"]'::jsonb, '{"categoryName": "TV Units", "colors": [{"name": "Natural", "hex": "#b99a75"}, {"name": "Warm White", "hex": "#e8e1d6"}], "sizes": ["Standard"], "subcategory": "tv", "fallbackImage": "https://images.unsplash.com/photo-1600566753086-00f18fb6b3ea?auto=format&fit=crop&w=1000&q=85", "fallbackImages": ["https://images.unsplash.com/photo-1600607687920-4e2a09cf159d?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1617806118233-18e1de247200?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1503602642458-232111445657?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1507473885765-e6ed057f782c?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1578500494198-246f612d3b3d?auto=format&fit=crop&w=1000&q=85"], "stock": 0, "is_featured": false}'::jsonb, true),
('tv-unit-eden', 'Eden Slatted TV Unit', 'A warm slatted-front media unit that keeps entertainment spaces composed.', 'tv-units', 25900.0, 'EGP', 'images/products/tv-unit-eden-1.svg', '["images/products/tv-unit-eden-1.svg", "images/products/tv-unit-eden-2.svg", "images/products/tv-unit-eden-3.svg", "images/products/tv-unit-eden-4.svg", "images/products/tv-unit-eden-5.svg"]'::jsonb, '{"categoryName": "TV Units", "colors": [{"name": "Natural", "hex": "#b99a75"}, {"name": "Warm White", "hex": "#e8e1d6"}], "sizes": ["Standard"], "subcategory": "tv", "fallbackImage": "https://images.unsplash.com/photo-1600607687920-4e2a09cf159d?auto=format&fit=crop&w=1000&q=85", "fallbackImages": ["https://images.unsplash.com/photo-1617806118233-18e1de247200?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1503602642458-232111445657?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1507473885765-e6ed057f782c?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1578500494198-246f612d3b3d?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1555041469-a586c61ea9bc?auto=format&fit=crop&w=1000&q=85"], "stock": 0, "is_featured": false}'::jsonb, true),
('tv-unit-milo', 'Milo Compact TV Bench', 'A compact TV bench with practical open and concealed storage.', 'tv-units', 14900.0, 'EGP', 'images/products/tv-unit-milo-1.svg', '["images/products/tv-unit-milo-1.svg", "images/products/tv-unit-milo-2.svg", "images/products/tv-unit-milo-3.svg", "images/products/tv-unit-milo-4.svg", "images/products/tv-unit-milo-5.svg"]'::jsonb, '{"categoryName": "TV Units", "colors": [{"name": "Natural", "hex": "#b99a75"}, {"name": "Warm White", "hex": "#e8e1d6"}], "sizes": ["Standard"], "subcategory": "tv", "fallbackImage": "https://images.unsplash.com/photo-1617806118233-18e1de247200?auto=format&fit=crop&w=1000&q=85", "fallbackImages": ["https://images.unsplash.com/photo-1503602642458-232111445657?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1507473885765-e6ed057f782c?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1578500494198-246f612d3b3d?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1555041469-a586c61ea9bc?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1616486338812-3dadae4b4ace?auto=format&fit=crop&w=1000&q=85"], "stock": 0, "is_featured": false}'::jsonb, true),
('tv-unit-aria', 'Aria Wall Media Cabinet', 'A floating media cabinet with a calm, architectural presence.', 'tv-units', 27800.0, 'EGP', 'images/products/tv-unit-aria-1.svg', '["images/products/tv-unit-aria-1.svg", "images/products/tv-unit-aria-2.svg", "images/products/tv-unit-aria-3.svg", "images/products/tv-unit-aria-4.svg", "images/products/tv-unit-aria-5.svg"]'::jsonb, '{"categoryName": "TV Units", "colors": [{"name": "Natural", "hex": "#b99a75"}, {"name": "Warm White", "hex": "#e8e1d6"}], "sizes": ["Standard"], "subcategory": "tv", "fallbackImage": "https://images.unsplash.com/photo-1503602642458-232111445657?auto=format&fit=crop&w=1000&q=85", "fallbackImages": ["https://images.unsplash.com/photo-1507473885765-e6ed057f782c?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1578500494198-246f612d3b3d?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1555041469-a586c61ea9bc?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1616486338812-3dadae4b4ace?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1618221195710-dd6b41faaea6?auto=format&fit=crop&w=1000&q=85"], "stock": 0, "is_featured": false}'::jsonb, true),
('tv-unit-vale', 'Vale Media Wall Unit', 'A coordinated media wall solution with display and closed storage.', 'tv-units', 36400.0, 'EGP', 'images/products/tv-unit-vale-1.svg', '["images/products/tv-unit-vale-1.svg", "images/products/tv-unit-vale-2.svg", "images/products/tv-unit-vale-3.svg", "images/products/tv-unit-vale-4.svg", "images/products/tv-unit-vale-5.svg"]'::jsonb, '{"categoryName": "TV Units", "colors": [{"name": "Natural", "hex": "#b99a75"}, {"name": "Warm White", "hex": "#e8e1d6"}], "sizes": ["Standard"], "subcategory": "tv", "fallbackImage": "https://images.unsplash.com/photo-1507473885765-e6ed057f782c?auto=format&fit=crop&w=1000&q=85", "fallbackImages": ["https://images.unsplash.com/photo-1578500494198-246f612d3b3d?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1555041469-a586c61ea9bc?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1616486338812-3dadae4b4ace?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1618221195710-dd6b41faaea6?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1600210492486-724fe5c67fb0?auto=format&fit=crop&w=1000&q=85"], "stock": 0, "is_featured": false}'::jsonb, true),
('tv-unit-ash', 'Ash Oak TV Console', 'An oak-look console with generous proportions for modern living rooms.', 'tv-units', 23800.0, 'EGP', 'images/products/tv-unit-ash-1.svg', '["images/products/tv-unit-ash-1.svg", "images/products/tv-unit-ash-2.svg", "images/products/tv-unit-ash-3.svg", "images/products/tv-unit-ash-4.svg", "images/products/tv-unit-ash-5.svg"]'::jsonb, '{"categoryName": "TV Units", "colors": [{"name": "Natural", "hex": "#b99a75"}, {"name": "Warm White", "hex": "#e8e1d6"}], "sizes": ["Standard"], "subcategory": "tv", "fallbackImage": "https://images.unsplash.com/photo-1578500494198-246f612d3b3d?auto=format&fit=crop&w=1000&q=85", "fallbackImages": ["https://images.unsplash.com/photo-1555041469-a586c61ea9bc?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1616486338812-3dadae4b4ace?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1618221195710-dd6b41faaea6?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1600210492486-724fe5c67fb0?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1615874694520-474822394e73?auto=format&fit=crop&w=1000&q=85"], "stock": 0, "is_featured": false}'::jsonb, true),
('tv-unit-cove', 'Cove Low TV Cabinet', 'A low-profile cabinet with softly rounded edges and useful storage.', 'tv-units', 20500.0, 'EGP', 'images/products/tv-unit-cove-1.svg', '["images/products/tv-unit-cove-1.svg", "images/products/tv-unit-cove-2.svg", "images/products/tv-unit-cove-3.svg", "images/products/tv-unit-cove-4.svg", "images/products/tv-unit-cove-5.svg"]'::jsonb, '{"categoryName": "TV Units", "colors": [{"name": "Natural", "hex": "#b99a75"}, {"name": "Warm White", "hex": "#e8e1d6"}], "sizes": ["Standard"], "subcategory": "tv", "fallbackImage": "https://images.unsplash.com/photo-1555041469-a586c61ea9bc?auto=format&fit=crop&w=1000&q=85", "fallbackImages": ["https://images.unsplash.com/photo-1616486338812-3dadae4b4ace?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1618221195710-dd6b41faaea6?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1600210492486-724fe5c67fb0?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1615874694520-474822394e73?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1567538096630-e0c55bd6374c?auto=format&fit=crop&w=1000&q=85"], "stock": 0, "is_featured": false}'::jsonb, true),
('mirror-arch', 'Arch Wall Mirror', 'A softly arched wall mirror that adds light and a graceful vertical line.', 'mirrors', 3900.0, 'EGP', 'images/products/mirror-arch-1.svg', '["images/products/mirror-arch-1.svg", "images/products/mirror-arch-2.svg", "images/products/mirror-arch-3.svg", "images/products/mirror-arch-4.svg", "images/products/mirror-arch-5.svg"]'::jsonb, '{"categoryName": "Mirrors", "colors": [{"name": "Natural", "hex": "#b99a75"}, {"name": "Warm White", "hex": "#e8e1d6"}], "sizes": ["Standard"], "subcategory": "mirror", "fallbackImage": "https://images.unsplash.com/photo-1616486338812-3dadae4b4ace?auto=format&fit=crop&w=1000&q=85", "fallbackImages": ["https://images.unsplash.com/photo-1618221195710-dd6b41faaea6?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1600210492486-724fe5c67fb0?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1615874694520-474822394e73?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1567538096630-e0c55bd6374c?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1616486029423-aaa4789e8c9a?auto=format&fit=crop&w=1000&q=85"], "stock": 0, "is_featured": true}'::jsonb, true),
('mirror-round', 'Halo Round Mirror', 'A round mirror with a clean frame and timeless appeal.', 'mirrors', 5900.0, 'EGP', 'images/products/mirror-round-1.svg', '["images/products/mirror-round-1.svg", "images/products/mirror-round-2.svg", "images/products/mirror-round-3.svg", "images/products/mirror-round-4.svg", "images/products/mirror-round-5.svg"]'::jsonb, '{"categoryName": "Mirrors", "colors": [{"name": "Natural", "hex": "#b99a75"}, {"name": "Warm White", "hex": "#e8e1d6"}], "sizes": ["Standard"], "subcategory": "mirror", "fallbackImage": "https://images.unsplash.com/photo-1618221195710-dd6b41faaea6?auto=format&fit=crop&w=1000&q=85", "fallbackImages": ["https://images.unsplash.com/photo-1600210492486-724fe5c67fb0?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1615874694520-474822394e73?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1567538096630-e0c55bd6374c?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1616486029423-aaa4789e8c9a?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1499933374294-4584851497cc?auto=format&fit=crop&w=1000&q=85"], "stock": 0, "is_featured": false}'::jsonb, true),
('mirror-oval', 'Oval Leaner Mirror', 'A full-length oval mirror designed to open up bedrooms and dressing areas.', 'mirrors', 7900.0, 'EGP', 'images/products/mirror-oval-1.svg', '["images/products/mirror-oval-1.svg", "images/products/mirror-oval-2.svg", "images/products/mirror-oval-3.svg", "images/products/mirror-oval-4.svg", "images/products/mirror-oval-5.svg"]'::jsonb, '{"categoryName": "Mirrors", "colors": [{"name": "Natural", "hex": "#b99a75"}, {"name": "Warm White", "hex": "#e8e1d6"}], "sizes": ["Standard"], "subcategory": "mirror", "fallbackImage": "https://images.unsplash.com/photo-1600210492486-724fe5c67fb0?auto=format&fit=crop&w=1000&q=85", "fallbackImages": ["https://images.unsplash.com/photo-1615874694520-474822394e73?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1567538096630-e0c55bd6374c?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1616486029423-aaa4789e8c9a?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1499933374294-4584851497cc?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1600607687939-ce8a6c25118c?auto=format&fit=crop&w=1000&q=85"], "stock": 0, "is_featured": false}'::jsonb, true),
('mirror-grid', 'Grid Frame Mirror', 'A statement grid mirror that adds structure and depth to a wall.', 'mirrors', 6200.0, 'EGP', 'images/products/mirror-grid-1.svg', '["images/products/mirror-grid-1.svg", "images/products/mirror-grid-2.svg", "images/products/mirror-grid-3.svg", "images/products/mirror-grid-4.svg", "images/products/mirror-grid-5.svg"]'::jsonb, '{"categoryName": "Mirrors", "colors": [{"name": "Natural", "hex": "#b99a75"}, {"name": "Warm White", "hex": "#e8e1d6"}], "sizes": ["Standard"], "subcategory": "mirror", "fallbackImage": "https://images.unsplash.com/photo-1615874694520-474822394e73?auto=format&fit=crop&w=1000&q=85", "fallbackImages": ["https://images.unsplash.com/photo-1567538096630-e0c55bd6374c?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1616486029423-aaa4789e8c9a?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1499933374294-4584851497cc?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1600607687939-ce8a6c25118c?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1505693416388-ac5ce068fe85?auto=format&fit=crop&w=1000&q=85"], "stock": 0, "is_featured": false}'::jsonb, true),
('mirror-rio', 'Rio Organic Mirror', 'An organically shaped mirror with a softly sculptural outline.', 'mirrors', 5400.0, 'EGP', 'images/products/mirror-rio-1.svg', '["images/products/mirror-rio-1.svg", "images/products/mirror-rio-2.svg", "images/products/mirror-rio-3.svg", "images/products/mirror-rio-4.svg", "images/products/mirror-rio-5.svg"]'::jsonb, '{"categoryName": "Mirrors", "colors": [{"name": "Natural", "hex": "#b99a75"}, {"name": "Warm White", "hex": "#e8e1d6"}], "sizes": ["Standard"], "subcategory": "mirror", "fallbackImage": "https://images.unsplash.com/photo-1567538096630-e0c55bd6374c?auto=format&fit=crop&w=1000&q=85", "fallbackImages": ["https://images.unsplash.com/photo-1616486029423-aaa4789e8c9a?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1499933374294-4584851497cc?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1600607687939-ce8a6c25118c?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1505693416388-ac5ce068fe85?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1600566753086-00f18fb6b3ea?auto=format&fit=crop&w=1000&q=85"], "stock": 0, "is_featured": false}'::jsonb, true),
('mirror-line', 'Line Full-Length Mirror', 'A simple full-length mirror with a slim frame for everyday use.', 'mirrors', 6800.0, 'EGP', 'images/products/mirror-line-1.svg', '["images/products/mirror-line-1.svg", "images/products/mirror-line-2.svg", "images/products/mirror-line-3.svg", "images/products/mirror-line-4.svg", "images/products/mirror-line-5.svg"]'::jsonb, '{"categoryName": "Mirrors", "colors": [{"name": "Natural", "hex": "#b99a75"}, {"name": "Warm White", "hex": "#e8e1d6"}], "sizes": ["Standard"], "subcategory": "mirror", "fallbackImage": "https://images.unsplash.com/photo-1616486029423-aaa4789e8c9a?auto=format&fit=crop&w=1000&q=85", "fallbackImages": ["https://images.unsplash.com/photo-1499933374294-4584851497cc?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1600607687939-ce8a6c25118c?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1505693416388-ac5ce068fe85?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1600566753086-00f18fb6b3ea?auto=format&fit=crop&w=1000&q=85", "https://images.unsplash.com/photo-1600607687920-4e2a09cf159d?auto=format&fit=crop&w=1000&q=85"], "stock": 0, "is_featured": false}'::jsonb, true)
on conflict (id) do nothing;


-- ===== 202612050001_database_driven_upgrade.sql =====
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

-- ===== 202612060001_account_addresses_skus.sql =====
-- HFD customer account, saved addresses, and permanent SKU upgrade.
-- Safe to run after:
--   202612010001_initial_hfd_schema.sql
--   202612020001_storefront_admin.sql
--   202612030001_production_readiness.sql
--   202612050001_database_driven_upgrade.sql
--
-- This migration is additive and idempotent. It preserves every existing
-- product, customer, profile, order, and order item. It never drops business
-- data and never rotates existing product IDs.

begin;

create extension if not exists pgcrypto;

-- ---------------------------------------------------------------------------
-- 1. Permanent product SKUs
-- ---------------------------------------------------------------------------
-- The existing product id (for example "#1005") remains the permanent internal
-- identifier. SKU is a second, human-readable stock-keeping code intended for
-- invoices, labels, and supplier communication. It is generated once and can
-- never be changed from the browser, exactly like the product id.
alter table public.products add column if not exists sku text;

create sequence if not exists public.hfd_product_sku_seq start with 1001;

drop index if exists public.products_sku_key;
drop trigger if exists hfd_product_sku_guard on public.products;

do $$
declare
  max_sku bigint;
  seq_last bigint;
  seq_called boolean;
  target bigint;
begin
  select coalesce(max((regexp_replace(sku, '[^0-9]', '', 'g'))::bigint), 1000)
  into max_sku
  from public.products
  where sku ~ '^HFD-[0-9]+$';

  select last_value, is_called into seq_last, seq_called
  from public.hfd_product_sku_seq;

  target := greatest(max_sku, case when seq_called then seq_last else seq_last - 1 end);
  perform setval('public.hfd_product_sku_seq', target, true);
end;
$$;

-- Backfill existing products. Prefer the numeric part of the permanent product
-- id so the first catalogue reads as HFD-001003, HFD-001005, etc.
update public.products
set sku = 'HFD-' || lpad(regexp_replace(id, '[^0-9]', '', 'g'), 6, '0')
where (sku is null or btrim(sku) = '')
  and id ~ '[0-9]';

update public.products
set sku = 'HFD-' || lpad(nextval('public.hfd_product_sku_seq')::text, 6, '0')
where sku is null or btrim(sku) = '';

do $$
declare
  max_sku bigint;
begin
  select coalesce(
    max(substring(upper(btrim(sku)) from '^HFD-([0-9]+)$')::bigint),
    1000
  )
  into max_sku
  from public.products;

  perform setval('public.hfd_product_sku_seq', greatest(max_sku, 1000), true);
end;
$$;

with duplicate_skus as (
  select id,
         row_number() over (partition by upper(btrim(sku)) order by id) as duplicate_number
  from public.products
  where sku is not null and btrim(sku) <> ''
)
update public.products p
set sku = 'HFD-' || lpad(nextval('public.hfd_product_sku_seq')::text, 6, '0')
from duplicate_skus d
where p.id = d.id
  and d.duplicate_number > 1;

create unique index if not exists products_sku_key on public.products (upper(sku));

create or replace function public.hfd_guard_product_sku()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' then
    -- A SKU is permanent once assigned.
    new.sku := old.sku;
    return new;
  end if;

  -- On insert the SKU is always generated by the database. A browser or API
  -- client cannot choose, reuse or overwrite a stock code.
  if new.id ~ '[0-9]' then
    new.sku := 'HFD-' || lpad(regexp_replace(new.id, '[^0-9]', '', 'g'), 6, '0');
  else
    new.sku := 'HFD-' || lpad(nextval('public.hfd_product_sku_seq')::text, 6, '0');
  end if;

  return new;
end;
$$;

-- Trigger name sorts after hfd_guard_product_id, so the permanent product id
-- already exists when the SKU is derived on insert.
drop trigger if exists hfd_product_sku_guard on public.products;
create trigger hfd_product_sku_guard
before insert or update on public.products
for each row execute function public.hfd_guard_product_sku();

-- Keep order item SKUs available even on databases where the earlier migration
-- was applied before the SKU column existed.
alter table public.order_items add column if not exists sku text;

-- ---------------------------------------------------------------------------
-- 2. Customer saved addresses
-- ---------------------------------------------------------------------------
create table if not exists public.addresses (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  label text not null default 'Home',
  full_name text not null,
  phone text not null,
  governorate text not null,
  governorate_id text,
  city text not null,
  street text not null,
  building text not null,
  apartment text,
  address text not null,
  notes text,
  is_default boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists addresses_user_idx on public.addresses (user_id, is_default desc, updated_at desc);
create index if not exists addresses_user_default_idx on public.addresses (user_id) where is_default;

drop trigger if exists addresses_touch_updated_at on public.addresses;
create trigger addresses_touch_updated_at
before update on public.addresses
for each row execute function public.hfd_touch_updated_at();

-- Only one default address per customer. The application sets the previous
-- default to false first; this index is the safety net for concurrent writes.
create unique index if not exists addresses_one_default_per_user
  on public.addresses (user_id)
  where is_default;

alter table public.addresses enable row level security;

drop policy if exists "addresses_owner_all" on public.addresses;
create policy "addresses_owner_all" on public.addresses for all to authenticated
using (user_id = auth.uid() or public.hfd_has_role(array['admin']))
with check (user_id = auth.uid() or public.hfd_has_role(array['admin']));

grant select, insert, update, delete on public.addresses to authenticated;

-- ---------------------------------------------------------------------------
-- 3. Claim guest orders after a verified customer signs in
-- ---------------------------------------------------------------------------
-- Guest checkout stores an order with user_id = null. When a verified customer
-- signs in with the same email address, their historical guest orders become
-- visible in My Orders. Unverified email addresses are ignored.
create or replace function public.hfd_claim_guest_orders()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  claimed integer := 0;
  auth_email text;
begin
  if auth.uid() is null then
    return 0;
  end if;

  select lower(u.email) into auth_email
  from auth.users u
  where u.id = auth.uid()
    and u.email_confirmed_at is not null;

  if auth_email is null or btrim(auth_email) = '' then
    return 0;
  end if;

  update public.orders o
  set user_id = auth.uid(), updated_at = now()
  where o.user_id is null
    and lower(o.customer_email) = auth_email
    and o.created_at > now() - interval '365 days';

  get diagnostics claimed = row_count;
  return claimed;
end;
$$;

revoke all on function public.hfd_claim_guest_orders() from public;
grant execute on function public.hfd_claim_guest_orders() to authenticated;

-- ---------------------------------------------------------------------------
-- 4. Refresh the Data API schema cache
-- ---------------------------------------------------------------------------
notify pgrst, 'reload schema';

commit;


-- ===== 202612070001_shop_by_items_hierarchy.sql =====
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


-- ===== 202612080001_centralized_category_and_flexible_size.sql =====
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


-- ===== 202612090001_product_import_manual_sku.sql =====
-- HFD product import: allow a validated manual SKU for NEW products.
--
-- The original SKU guard always generated a SKU on insert, which was correct
-- for products created from the admin form. The Excel importer may also supply
-- a manual SKU, so this migration keeps the permanence rules while accepting
-- a non-empty SKU on insert. The existing unique index on upper(sku) remains the
-- database-level guarantee that two products can never share a SKU.
--
-- Safe to run after:
--   202612060001_account_addresses_skus.sql
--
-- This migration is additive and idempotent. It does not modify or delete any
-- product, order, customer or category row.

begin;

create extension if not exists pgcrypto;
create sequence if not exists public.hfd_product_sku_seq start with 1001;

create or replace function public.hfd_guard_product_sku()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' then
    -- A SKU is permanent once assigned.
    new.sku := old.sku;
    return new;
  end if;

  -- A manual SKU supplied by the authenticated importer is preserved. The
  -- unique index below rejects a duplicate even under concurrent writes, and
  -- the server re-checks the catalogue before every insert.
  if new.sku is not null and btrim(new.sku) <> '' then
    new.sku := btrim(new.sku);
    return new;
  end if;

  if new.id ~ '[0-9]' then
    new.sku := 'HFD-' || lpad(regexp_replace(new.id, '[^0-9]', '', 'g'), 6, '0');
  else
    new.sku := 'HFD-' || lpad(nextval('public.hfd_product_sku_seq')::text, 6, '0');
  end if;

  return new;
end;
$$;

drop trigger if exists hfd_product_sku_guard on public.products;
create trigger hfd_product_sku_guard
before insert or update on public.products
for each row execute function public.hfd_guard_product_sku();

create unique index if not exists products_sku_key on public.products (upper(sku));

commit;


-- ===== 202612100001_ai_studio_hero_banners_color_variants.sql =====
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


-- ===== 202612110001_hero_banners.sql =====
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


-- ===== 202612120001_product_size_variants.sql =====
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


-- ===== 202612150001_ai_generation_jobs.sql =====
-- Durable, user-owned HFD AI Studio generation queue.
-- Run after 202612100001_ai_studio_hero_banners_color_variants.sql.

begin;

create table if not exists public.ai_generation_jobs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  idempotency_key text not null check (length(idempotency_key) between 8 and 128),
  tool text not null check (tool in (
    'product-photography','room-designer','reference-transformation',
    'product-360','background-editor'
  )),
  status text not null default 'queued' check (status in (
    'queued','analyzing','searching_products','preparing_prompt',
    'generating_image','processing_image','saving_result',
    'completed','failed','cancelled'
  )),
  stage_message text not null default 'Waiting for an AI worker.',
  payload jsonb not null default '{}'::jsonb,
  source_paths jsonb not null default '{}'::jsonb,
  provider_mode text not null default 'auto',
  provider text,
  model text,
  provider_job_id text,
  result_path text,
  creation_key uuid not null default gen_random_uuid() unique,
  creation_id uuid references public.ai_creations(id) on delete set null,
  error_message text,
  cancel_requested_at timestamptz,
  worker_id uuid,
  lease_expires_at timestamptz,
  attempt_count integer not null default 0 check (attempt_count >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  started_at timestamptz,
  completed_at timestamptz,
  unique (user_id, idempotency_key)
);

create index if not exists ai_generation_jobs_queue_idx
  on public.ai_generation_jobs (created_at)
  where status = 'queued';
create index if not exists ai_generation_jobs_lease_idx
  on public.ai_generation_jobs (lease_expires_at)
  where status in (
    'analyzing','searching_products','preparing_prompt',
    'generating_image','processing_image','saving_result'
  );
create index if not exists ai_generation_jobs_user_created_idx
  on public.ai_generation_jobs (user_id, created_at desc);

alter table public.ai_generation_jobs enable row level security;

drop policy if exists "ai_generation_jobs_owner_select" on public.ai_generation_jobs;
create policy "ai_generation_jobs_owner_select" on public.ai_generation_jobs
  for select to authenticated
  using (user_id = auth.uid());

revoke all on public.ai_generation_jobs from anon, authenticated;
grant select on public.ai_generation_jobs to authenticated;
grant all on public.ai_generation_jobs to service_role;

create or replace function public.claim_ai_generation_job(p_worker_id uuid)
returns setof public.ai_generation_jobs
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  claimed public.ai_generation_jobs;
begin
  update public.ai_generation_jobs
  set status = 'cancelled',
      stage_message = 'Cancelled before processing.',
      completed_at = now(),
      updated_at = now(),
      worker_id = null,
      lease_expires_at = null
  where status = 'queued' and cancel_requested_at is not null;

  update public.ai_generation_jobs
  set status = 'cancelled',
      stage_message = 'Cancelled after the worker stopped.',
      completed_at = now(),
      updated_at = now(),
      worker_id = null,
      lease_expires_at = null
  where status in (
    'analyzing','searching_products','preparing_prompt',
    'generating_image','processing_image','saving_result'
  )
    and cancel_requested_at is not null
    and lease_expires_at < now();

  -- Never repeat an external generation whose outcome cannot be proven. A
  -- Stable Horde job can be resumed by its persisted provider job id, and any
  -- job with a saved result object can finish persistence without regeneration.
  update public.ai_generation_jobs
  set status = 'failed',
      stage_message = 'The worker stopped while generation was in progress.',
      error_message = 'The outcome could not be confirmed, so no automatic retry was started to avoid a duplicate provider charge.',
      completed_at = now(),
      updated_at = now(),
      worker_id = null,
      lease_expires_at = null
  where status in ('generating_image','processing_image','saving_result')
    and lease_expires_at < now()
    and result_path is null
    and not (provider = 'stablehorde' and provider_job_id is not null);

  select * into claimed
  from public.ai_generation_jobs
  where cancel_requested_at is null
    and (
      status = 'queued'
      or (
        lease_expires_at < now()
        and status in ('analyzing','searching_products','preparing_prompt')
      )
      or (
        lease_expires_at < now()
        and status in ('generating_image','processing_image','saving_result')
        and (
          result_path is not null
          or (provider = 'stablehorde' and provider_job_id is not null)
        )
      )
    )
  order by created_at
    limit 1
    for update skip locked;

  if claimed.id is null then
    return;
  end if;

  update public.ai_generation_jobs
  set worker_id = p_worker_id,
      lease_expires_at = now() + interval '90 seconds',
      attempt_count = attempt_count + 1,
      started_at = coalesce(started_at, now()),
      updated_at = now()
  where id = claimed.id
  returning * into claimed;

  return next claimed;
end;
$$;

revoke all on function public.claim_ai_generation_job(uuid) from public, anon, authenticated;
grant execute on function public.claim_ai_generation_job(uuid) to service_role;

commit;


-- ===== 202612160001_fal_provider_job_recovery.sql =====
-- Allow the durable worker to resume existing fal queue requests after a restart.
-- Run after 202612150001_ai_generation_jobs.sql.

begin;

create or replace function public.claim_ai_generation_job(p_worker_id uuid)
returns setof public.ai_generation_jobs
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  claimed public.ai_generation_jobs;
begin
  update public.ai_generation_jobs
  set status = 'cancelled',
      stage_message = 'Cancelled before processing.',
      completed_at = now(),
      updated_at = now(),
      worker_id = null,
      lease_expires_at = null
  where status = 'queued' and cancel_requested_at is not null;

  update public.ai_generation_jobs
  set status = 'cancelled',
      stage_message = 'Cancelled after the worker stopped.',
      completed_at = now(),
      updated_at = now(),
      worker_id = null,
      lease_expires_at = null
  where status in (
    'analyzing','searching_products','preparing_prompt',
    'generating_image','processing_image','saving_result'
  )
    and cancel_requested_at is not null
    and lease_expires_at < now();

  -- Do not submit a second paid request when a fal provider request is resumable.
  update public.ai_generation_jobs
  set status = 'failed',
      stage_message = 'The worker stopped while generation was in progress.',
      error_message = 'The outcome could not be confirmed, so no automatic retry was started to avoid a duplicate provider charge.',
      completed_at = now(),
      updated_at = now(),
      worker_id = null,
      lease_expires_at = null
  where status in ('generating_image','processing_image','saving_result')
    and lease_expires_at < now()
    and result_path is null
    and not (provider in ('stablehorde','fal') and provider_job_id is not null);

  select * into claimed
  from public.ai_generation_jobs
  where cancel_requested_at is null
    and (
      status = 'queued'
      or (
        lease_expires_at < now()
        and status in ('analyzing','searching_products','preparing_prompt')
      )
      or (
        lease_expires_at < now()
        and status in ('generating_image','processing_image','saving_result')
        and (
          result_path is not null
          or (provider in ('stablehorde','fal') and provider_job_id is not null)
        )
      )
    )
  order by created_at
    limit 1
    for update skip locked;

  if claimed.id is null then
    return;
  end if;

  update public.ai_generation_jobs
  set worker_id = p_worker_id,
      lease_expires_at = now() + interval '90 seconds',
      attempt_count = attempt_count + 1,
      started_at = coalesce(started_at, now()),
      updated_at = now()
  where id = claimed.id
  returning * into claimed;

  return next claimed;
end;
$$;

commit;


-- ===== 202612160002_prevent_duplicate_ai_job_claims.sql =====
-- Prevent another worker from reclaiming a queued job while its lease is active.

begin;

create or replace function public.claim_ai_generation_job(p_worker_id uuid)
returns setof public.ai_generation_jobs
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  claimed public.ai_generation_jobs;
begin
  update public.ai_generation_jobs
  set status = 'cancelled',
      stage_message = 'Cancelled before processing.',
      completed_at = now(),
      updated_at = now(),
      worker_id = null,
      lease_expires_at = null
  where status = 'queued' and cancel_requested_at is not null;

  update public.ai_generation_jobs
  set status = 'cancelled',
      stage_message = 'Cancelled after the worker stopped.',
      completed_at = now(),
      updated_at = now(),
      worker_id = null,
      lease_expires_at = null
  where status in (
    'analyzing','searching_products','preparing_prompt',
    'generating_image','processing_image','saving_result'
  )
    and cancel_requested_at is not null
    and lease_expires_at < now();

  -- Do not submit a second paid request when a provider request is resumable.
  update public.ai_generation_jobs
  set status = 'failed',
      stage_message = 'The worker stopped while generation was in progress.',
      error_message = 'The outcome could not be confirmed, so no automatic retry was started to avoid a duplicate provider charge.',
      completed_at = now(),
      updated_at = now(),
      worker_id = null,
      lease_expires_at = null
  where status in ('generating_image','processing_image','saving_result')
    and lease_expires_at < now()
    and result_path is null
    and not (provider in ('stablehorde','fal') and provider_job_id is not null);

  select * into claimed
  from public.ai_generation_jobs
  where cancel_requested_at is null
    and (
      (
        status = 'queued'
        and (worker_id is null or lease_expires_at < now())
      )
      or (
        lease_expires_at < now()
        and status in ('analyzing','searching_products','preparing_prompt')
      )
      or (
        lease_expires_at < now()
        and status in ('generating_image','processing_image','saving_result')
        and (
          result_path is not null
          or (provider in ('stablehorde','fal') and provider_job_id is not null)
        )
      )
    )
  order by created_at
    limit 1
    for update skip locked;

  if claimed.id is null then
    return;
  end if;

  update public.ai_generation_jobs
  set worker_id = p_worker_id,
      lease_expires_at = now() + interval '90 seconds',
      attempt_count = attempt_count + 1,
      started_at = coalesce(started_at, now()),
      updated_at = now()
  where id = claimed.id
  returning * into claimed;

  return next claimed;
end;
$$;

commit;


-- ===== 202612170001_ai_generation_job_trace_metadata.sql =====
begin;

alter table public.ai_generation_jobs
  add column if not exists session_id uuid,
  add column if not exists request_id uuid,
  add column if not exists source_page text,
  add column if not exists retry_of uuid references public.ai_generation_jobs(id) on delete set null;

comment on column public.ai_generation_jobs.session_id is
  'Validated Supabase auth session identifier; never an access token.';
comment on column public.ai_generation_jobs.request_id is
  'HFD-generated request correlation identifier for the initial submit request.';
comment on column public.ai_generation_jobs.source_page is
  'Allowlisted page path that submitted the explicit Generate action.';
comment on column public.ai_generation_jobs.retry_of is
  'Original failed job ID for an explicitly submitted retry.';

create index if not exists ai_generation_jobs_retry_of_idx
  on public.ai_generation_jobs (retry_of)
  where retry_of is not null;

commit;


-- ===== 202612170002_music_management.sql =====
begin;

create extension if not exists pgcrypto;

create table if not exists public.music_playlists (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(btrim(name)) between 1 and 100),
  sort_order integer not null default 0 check (sort_order >= 0),
  is_active boolean not null default true,
  is_published boolean not null default false,
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.music_tracks (
  id uuid primary key default gen_random_uuid(),
  title text not null check (length(btrim(title)) between 1 and 160),
  artist text not null check (length(btrim(artist)) between 1 and 120),
  audio_url text not null,
  cover_image_url text,
  display_order integer not null default 0 check (display_order >= 0),
  is_active boolean not null default true,
  is_published boolean not null default false,
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.music_playlist_tracks (
  playlist_id uuid not null references public.music_playlists(id) on delete cascade,
  track_id uuid not null references public.music_tracks(id) on delete cascade,
  display_order integer not null default 0 check (display_order >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (playlist_id, track_id)
);

create table if not exists public.music_settings (
  id smallint primary key default 1 check (id = 1),
  is_enabled boolean not null default false,
  default_playlist_id uuid references public.music_playlists(id) on delete set null,
  default_volume numeric(3,2) not null default 0.25 check (default_volume between 0 and 1),
  show_player boolean not null default true,
  welcome_prompt_enabled boolean not null default true,
  auto_progression boolean not null default true,
  shuffle_mode boolean not null default false,
  repeat_playlist boolean not null default false,
  repeat_single boolean not null default false,
  is_published boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint music_settings_repeat_mode_check check (not (repeat_playlist and repeat_single))
);

create or replace function public.hfd_music_set_updated_at()
returns trigger language plpgsql set search_path = '' as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists music_playlists_set_updated_at on public.music_playlists;
create trigger music_playlists_set_updated_at
  before update on public.music_playlists
  for each row execute procedure public.hfd_music_set_updated_at();
drop trigger if exists music_tracks_set_updated_at on public.music_tracks;
create trigger music_tracks_set_updated_at
  before update on public.music_tracks
  for each row execute procedure public.hfd_music_set_updated_at();
drop trigger if exists music_playlist_tracks_set_updated_at on public.music_playlist_tracks;
create trigger music_playlist_tracks_set_updated_at
  before update on public.music_playlist_tracks
  for each row execute procedure public.hfd_music_set_updated_at();
drop trigger if exists music_settings_set_updated_at on public.music_settings;
create trigger music_settings_set_updated_at
  before update on public.music_settings
  for each row execute procedure public.hfd_music_set_updated_at();

create index if not exists music_playlists_public_order_idx
  on public.music_playlists (is_active, is_published, sort_order, name);
create index if not exists music_tracks_public_order_idx
  on public.music_tracks (is_active, is_published, display_order, title);
create index if not exists music_playlist_tracks_order_idx
  on public.music_playlist_tracks (playlist_id, display_order, created_at);
create index if not exists music_playlist_tracks_track_idx
  on public.music_playlist_tracks (track_id);
create index if not exists music_settings_default_playlist_idx
  on public.music_settings (default_playlist_id);

alter table public.music_playlists enable row level security;
alter table public.music_tracks enable row level security;
alter table public.music_playlist_tracks enable row level security;
alter table public.music_settings enable row level security;

grant select on public.music_playlists, public.music_tracks,
  public.music_playlist_tracks, public.music_settings to anon, authenticated;
grant insert, update, delete on public.music_playlists, public.music_tracks,
  public.music_playlist_tracks, public.music_settings to authenticated;
grant all on public.music_playlists, public.music_tracks,
  public.music_playlist_tracks, public.music_settings to service_role;

drop policy if exists "music_playlists_public_read" on public.music_playlists;
create policy "music_playlists_public_read" on public.music_playlists
  for select to anon, authenticated
  using (is_active and is_published);
drop policy if exists "music_playlists_admin_all" on public.music_playlists;
create policy "music_playlists_admin_all" on public.music_playlists
  for all to authenticated
  using (public.hfd_has_role(array['admin']))
  with check (public.hfd_has_role(array['admin']));

drop policy if exists "music_tracks_public_read" on public.music_tracks;
create policy "music_tracks_public_read" on public.music_tracks
  for select to anon, authenticated
  using (is_active and is_published);
drop policy if exists "music_tracks_admin_all" on public.music_tracks;
create policy "music_tracks_admin_all" on public.music_tracks
  for all to authenticated
  using (public.hfd_has_role(array['admin']))
  with check (public.hfd_has_role(array['admin']));

drop policy if exists "music_playlist_tracks_public_read" on public.music_playlist_tracks;
create policy "music_playlist_tracks_public_read" on public.music_playlist_tracks
  for select to anon, authenticated
  using (
    exists (
      select 1 from public.music_playlists p
      where p.id = playlist_id and p.is_active and p.is_published
    )
    and exists (
      select 1 from public.music_tracks t
      where t.id = track_id and t.is_active and t.is_published
    )
  );
drop policy if exists "music_playlist_tracks_admin_all" on public.music_playlist_tracks;
create policy "music_playlist_tracks_admin_all" on public.music_playlist_tracks
  for all to authenticated
  using (public.hfd_has_role(array['admin']))
  with check (public.hfd_has_role(array['admin']));

drop policy if exists "music_settings_public_read" on public.music_settings;
create policy "music_settings_public_read" on public.music_settings
  for select to anon, authenticated
  using (is_published);
drop policy if exists "music_settings_admin_all" on public.music_settings;
create policy "music_settings_admin_all" on public.music_settings
  for all to authenticated
  using (public.hfd_has_role(array['admin']))
  with check (public.hfd_has_role(array['admin']));

insert into public.music_settings (
  id, is_enabled, default_volume, show_player, welcome_prompt_enabled,
  auto_progression, shuffle_mode, repeat_playlist, repeat_single, is_published
)
values (1, false, 0.25, true, true, true, false, false, false, true)
on conflict (id) do nothing;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'hfd-music',
  'hfd-music',
  false,
  52428800,
  array['audio/mpeg','audio/wav','audio/x-wav','audio/ogg','application/ogg']
)
on conflict (id) do nothing;

drop policy if exists "hfd_music_admin_all" on storage.objects;
create policy "hfd_music_admin_all" on storage.objects
  for all to authenticated
  using (bucket_id = 'hfd-music' and public.hfd_has_role(array['admin']))
  with check (bucket_id = 'hfd-music' and public.hfd_has_role(array['admin']));

notify pgrst, 'reload schema';

commit;


-- ===== 202612170003_music_url_queue.sql =====
begin;

alter table public.music_tracks
  alter column title drop not null,
  alter column artist drop not null,
  add column if not exists storage_path text,
  add column if not exists original_filename text;

create index if not exists music_tracks_active_queue_idx
  on public.music_tracks (created_at, id)
  where is_active and is_published;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'hfd-music',
  'hfd-music',
  false,
  26214400,
  array['audio/mpeg','audio/wav','audio/x-wav','audio/ogg','application/ogg']
)
on conflict (id) do update
set public = false,
    file_size_limit = excluded.file_size_limit,
    allowed_mime_types = excluded.allowed_mime_types;

notify pgrst, 'reload schema';

commit;


-- ===== 202612180001_ai_architect_projects_rooms.sql =====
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


-- ===== 202612190001_ai_project_file_intelligence.sql =====
-- Private customer file intake and a leased processing queue for AI Architect.
-- Run after 202612180001_ai_architect_projects_rooms.sql.

begin;

create unique index if not exists ai_project_rooms_owner_project_unique_idx
  on public.ai_project_rooms (id, project_id, user_id);

create table if not exists public.ai_project_files (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null,
  room_id uuid,
  user_id uuid not null references public.profiles(id) on delete cascade,
  original_name text not null check (length(original_name) between 1 and 255),
  mime_type text not null check (length(mime_type) between 1 and 100),
  extension text not null check (extension in ('pdf','dwg','dxf','jpg','jpeg','png','webp','heic','heif')),
  size_bytes bigint not null check (size_bytes between 1 and 26214400),
  sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  storage_path text not null unique,
  status text not null default 'queued' check (status in (
    'queued','processing','completed','needs_review','failed','cancelled'
  )),
  stage text not null default 'queued' check (length(stage) between 1 and 80),
  classification text not null default 'unknown' check (classification in (
    'architectural-floor-plan','residential-floor-plan','commercial-floor-plan',
    'interior-elevation','architectural-section','technical-drawing',
    'room-photograph','furniture-reference','product-reference',
    'complete-project-document','unknown'
  )),
  classification_confidence numeric(4,3) not null default 0
    check (classification_confidence between 0 and 1),
  classification_evidence jsonb not null default '[]'::jsonb,
  analysis jsonb not null default '{}'::jsonb,
  error_code text,
  error_message text,
  cancel_requested_at timestamptz,
  worker_id uuid,
  lease_expires_at timestamptz,
  attempt_count integer not null default 0 check (attempt_count between 0 and 10),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  completed_at timestamptz,
  foreign key (project_id, user_id)
    references public.ai_projects(id, user_id) on delete cascade,
  foreign key (room_id, project_id, user_id)
    references public.ai_project_rooms(id, project_id, user_id) on delete cascade,
  unique (project_id, user_id, sha256)
);

create index if not exists ai_project_files_owner_project_idx
  on public.ai_project_files (user_id, project_id, created_at desc);
create index if not exists ai_project_files_room_idx
  on public.ai_project_files (room_id, project_id, user_id)
  where room_id is not null;
create index if not exists ai_project_files_queue_idx
  on public.ai_project_files (created_at)
  where status = 'queued';
create index if not exists ai_project_files_lease_idx
  on public.ai_project_files (lease_expires_at)
  where status = 'processing';

create or replace function public.hfd_ai_project_files_touch_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists ai_project_files_touch_updated_at on public.ai_project_files;
create trigger ai_project_files_touch_updated_at
before update on public.ai_project_files
for each row execute function public.hfd_ai_project_files_touch_updated_at();

create or replace function public.hfd_ai_project_files_touch_project()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  update public.ai_projects
  set updated_at = now()
  where id = new.project_id and user_id = new.user_id;
  return new;
end;
$$;

drop trigger if exists ai_project_files_touch_project on public.ai_project_files;
create trigger ai_project_files_touch_project
after insert on public.ai_project_files
for each row execute function public.hfd_ai_project_files_touch_project();

alter table public.ai_project_files enable row level security;

drop policy if exists "ai_project_files_owner_select" on public.ai_project_files;
create policy "ai_project_files_owner_select" on public.ai_project_files
  for select to authenticated
  using (user_id = auth.uid());

revoke all on public.ai_project_files from anon, authenticated;
grant select on public.ai_project_files to authenticated;
grant all on public.ai_project_files to service_role;

create or replace function public.claim_ai_project_file(p_worker_id uuid)
returns setof public.ai_project_files
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  claimed public.ai_project_files;
begin
  if p_worker_id is null then
    raise exception 'p_worker_id is required';
  end if;

  update public.ai_project_files
  set status = 'cancelled',
      stage = 'cancelled',
      completed_at = now(),
      worker_id = null,
      lease_expires_at = null
  where status = 'queued' and cancel_requested_at is not null;

  update public.ai_project_files
  set status = 'cancelled',
      stage = 'cancelled',
      completed_at = now(),
      worker_id = null,
      lease_expires_at = null
  where status = 'processing'
    and cancel_requested_at is not null
    and lease_expires_at < now();

  update public.ai_project_files
  set status = 'failed',
    stage = 'processing failed',
    error_code = 'attempt_limit_reached',
    error_message = 'Processing stopped after repeated worker failures. Please retry or contact HFD support.',
    worker_id = null,
    lease_expires_at = null,
    completed_at = now()
  where status = 'processing'
    and cancel_requested_at is null
    and lease_expires_at < now()
    and attempt_count >= 10;

  select * into claimed
  from public.ai_project_files
  where cancel_requested_at is null
    and (
      status = 'queued'
      or (status = 'processing' and lease_expires_at < now())
    )
    and attempt_count < 10
  order by created_at
  limit 1
  for update skip locked;

  if claimed.id is null then
    return;
  end if;

  update public.ai_project_files
  set status = 'processing',
      stage = 'starting',
      worker_id = p_worker_id,
      lease_expires_at = now() + interval '90 seconds',
      attempt_count = attempt_count + 1
  where id = claimed.id
  returning * into claimed;

  return next claimed;
end;
$$;

revoke all on function public.claim_ai_project_file(uuid) from public, anon, authenticated;
grant execute on function public.claim_ai_project_file(uuid) to service_role;

do $$
begin
  if not exists (select 1 from storage.buckets where id = 'hfd-ai-private') then
    raise exception 'Required private bucket hfd-ai-private does not exist; apply the HFD base schema first.';
  end if;
end;
$$;

update storage.buckets bucket
set allowed_mime_types = (
  select array_agg(distinct mime_type order by mime_type)
  from unnest(
    coalesce(bucket.allowed_mime_types, array[]::text[])
    || array[
      'image/heic','image/heif',
      'image/vnd.dwg','application/acad','application/x-dwg',
      'image/vnd.dxf','application/dxf'
    ]::text[]
  ) as allowed_types(mime_type)
)
where bucket.id = 'hfd-ai-private';

commit;


-- ===== 202612200001_ai_project_deletion.sql =====
-- Enable explicitly confirmed, owner-scoped project deletion.
-- The existing ai_projects owner policy limits DELETE to auth.uid().
-- Private file objects are removed by the authenticated application request.

begin;

grant delete on public.ai_projects to authenticated;

create or replace function public.hfd_ai_project_deletion_ready()
returns boolean
language sql
stable
security invoker
set search_path = ''
as $$
  select has_table_privilege('authenticated', 'public.ai_projects', 'DELETE');
$$;

revoke all on function public.hfd_ai_project_deletion_ready() from public, anon;
grant execute on function public.hfd_ai_project_deletion_ready() to authenticated;

commit;

-- ===== 202612210001_ai_project_completion.sql =====
-- Persist explicit full or partial project completion without archiving rooms.

begin;

alter table public.ai_projects
  add column if not exists completion_status text not null default 'in_progress';

alter table public.ai_projects
  add column if not exists completion_details jsonb not null default '{}'::jsonb;

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conname = 'ai_projects_completion_status_check'
      and conrelid = 'public.ai_projects'::regclass
  ) then
    alter table public.ai_projects
      add constraint ai_projects_completion_status_check
      check (completion_status in ('in_progress', 'completed', 'partially_completed'));
  end if;
end
$$;

create or replace function public.hfd_ai_projects_reopen_on_room_change()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  update public.ai_projects
  set completion_status = 'in_progress',
      completion_details = '{}'::jsonb
  where id = new.project_id
    and completion_status <> 'in_progress';
  return new;
end;
$$;

drop trigger if exists ai_project_rooms_reopen_completed_project on public.ai_project_rooms;
create trigger ai_project_rooms_reopen_completed_project
after insert or update on public.ai_project_rooms
for each row execute function public.hfd_ai_projects_reopen_on_room_change();

commit;


-- ===== 202612220001_ai_project_deletion_outbox.sql =====
-- Keep project deletion and its durable private-file cleanup manifest in one
-- database transaction so a failed project delete never removes its files.

begin;

create table if not exists public.ai_project_deletion_jobs (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null,
  user_id uuid not null,
  storage_paths text[] not null default '{}',
  generation_job_ids uuid[] not null default '{}',
  creation_ids uuid[] not null default '{}',
  status text not null default 'pending'
    check (status in ('pending', 'completed')),
  attempt_count integer not null default 0 check (attempt_count >= 0),
  worker_id uuid,
  lease_expires_at timestamptz,
  last_error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  completed_at timestamptz
);

create index if not exists ai_project_deletion_jobs_pending_idx
  on public.ai_project_deletion_jobs (created_at)
  where status = 'pending';

alter table public.ai_project_deletion_jobs enable row level security;
revoke all on public.ai_project_deletion_jobs from public, anon, authenticated;
grant all on public.ai_project_deletion_jobs to service_role;

create or replace function public.hfd_delete_ai_project_with_cleanup(
  p_project_id uuid,
  p_user_id uuid,
  p_storage_paths text[],
  p_generation_job_ids uuid[],
  p_creation_ids uuid[]
)
returns table (deletion_job_id uuid, deleted_project_id uuid)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_project_id uuid;
  v_job_id uuid;
begin
  if p_project_id is null or p_user_id is null then
    raise exception 'Project and owner identifiers are required.';
  end if;

  if exists (
    select 1
    from unnest(coalesce(p_storage_paths, array[]::text[])) as paths(storage_path)
    where storage_path is null
      or left(storage_path, length(p_user_id::text) + 1) <> (p_user_id::text || '/')
  ) then
    raise exception 'Project cleanup paths must belong to the verified owner.';
  end if;

  select project.id into v_project_id
  from public.ai_projects as project
  where project.id = p_project_id
    and project.user_id = p_user_id
  for update;

  if not found then
    return;
  end if;

  delete from public.ai_projects as project
  where project.id = p_project_id
    and project.user_id = p_user_id
  returning project.id into v_project_id;

  if not found then
    return;
  end if;

  insert into public.ai_project_deletion_jobs (
    project_id,
    user_id,
    storage_paths,
    generation_job_ids,
    creation_ids
  )
  values (
    p_project_id,
    p_user_id,
    coalesce(p_storage_paths, array[]::text[]),
    coalesce(p_generation_job_ids, array[]::uuid[]),
    coalesce(p_creation_ids, array[]::uuid[])
  )
  returning id into v_job_id;

  return query select v_job_id, v_project_id;
end;
$$;

revoke all on function public.hfd_delete_ai_project_with_cleanup(uuid, uuid, text[], uuid[], uuid[])
  from public, anon, authenticated;
grant execute on function public.hfd_delete_ai_project_with_cleanup(uuid, uuid, text[], uuid[], uuid[])
  to service_role;

create or replace function public.claim_hfd_ai_project_deletion(
  p_worker_id uuid,
  p_job_id uuid default null
)
returns setof public.ai_project_deletion_jobs
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_worker_id is null then
    raise exception 'A deletion worker identifier is required.';
  end if;

  return query
  with candidate as (
    select job.id
    from public.ai_project_deletion_jobs as job
    where job.status = 'pending'
      and (p_job_id is null or job.id = p_job_id)
      and (job.worker_id is null or job.lease_expires_at < now())
    order by job.created_at, job.id
    for update skip locked
    limit 1
  )
  update public.ai_project_deletion_jobs as job
  set worker_id = p_worker_id,
      lease_expires_at = now() + interval '2 minutes',
      attempt_count = job.attempt_count + 1,
      updated_at = now()
  from candidate
  where job.id = candidate.id
  returning job.*;
end;
$$;

revoke all on function public.claim_hfd_ai_project_deletion(uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.claim_hfd_ai_project_deletion(uuid, uuid)
  to service_role;

commit;


-- ===== 202612230001_ai_project_deletion_readiness_service_role.sql =====
-- Allow the trusted server role to run the read-only deletion prerequisite check.
-- The readiness function only reports whether authenticated owners have DELETE.

begin;

do $$
begin
  if to_regprocedure('public.hfd_ai_project_deletion_ready()') is null then
    raise exception 'Apply supabase/migrations/202612200001_ai_project_deletion.sql before this migration.';
  end if;
end;
$$;

grant execute on function public.hfd_ai_project_deletion_ready() to service_role;

commit;

-- ===== 202612230002_announcement_bar.sql =====
-- Individual, ordered storefront announcements and reel settings.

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
  for select to anon, authenticated using (is_active = true);

drop policy if exists "announcement_bar_admin_all" on public.announcement_bar_items;
create policy "announcement_bar_admin_all" on public.announcement_bar_items
  for all to authenticated
  using (public.hfd_has_role(array['admin']))
  with check (public.hfd_has_role(array['admin']));

drop policy if exists "announcement_bar_settings_public_read" on public.announcement_bar_settings;
create policy "announcement_bar_settings_public_read" on public.announcement_bar_settings
  for select to anon, authenticated using (true);

drop policy if exists "announcement_bar_settings_admin_all" on public.announcement_bar_settings;
create policy "announcement_bar_settings_admin_all" on public.announcement_bar_settings
  for all to authenticated
  using (public.hfd_has_role(array['admin']))
  with check (public.hfd_has_role(array['admin']));

drop function if exists public.admin_save_announcement_bar(jsonb, jsonb, uuid);
drop function if exists public.admin_save_announcement_bar(jsonb, jsonb, uuid, uuid[]);

create function public.admin_save_announcement_bar(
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
declare
  announcement record;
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

  if cardinality(p_deleted_ids) > 0 then
    delete from public.announcement_bar_items
    where id = any(p_deleted_ids);
  end if;

  for announcement in
    select entry.id, entry.text, entry.language, entry.is_active, entry.display_order
    from jsonb_to_recordset(p_announcements) as entry(
      id uuid,
      text text,
      language text,
      is_active boolean,
      display_order integer
    )
  loop
    update public.announcement_bar_items
    set text = announcement.text,
        language = announcement.language,
        is_active = announcement.is_active,
        display_order = announcement.display_order,
        updated_at = now()
    where id = announcement.id;

    if not found then
      insert into public.announcement_bar_items (
        id, text, language, is_active, display_order, updated_at
      )
      values (
        announcement.id,
        announcement.text,
        announcement.language,
        announcement.is_active,
        announcement.display_order,
        now()
      );
    end if;
  end loop;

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

-- ===== 202612240001_remove_legacy_hfd_designer.sql =====
-- Remove only the legacy HFD Designer / AI Architect database objects.
-- AI Studio creations, generation jobs, storage, and shared tables are preserved.

begin;

drop trigger if exists ai_project_files_touch_updated_at on public.ai_project_files;
drop trigger if exists ai_project_files_touch_project on public.ai_project_files;
drop trigger if exists ai_project_rooms_touch_updated_at on public.ai_project_rooms;
drop trigger if exists ai_project_rooms_reopen_completed_project on public.ai_project_rooms;
drop trigger if exists ai_projects_touch_updated_at on public.ai_projects;

drop policy if exists "ai_project_files_owner_select" on public.ai_project_files;
drop policy if exists "ai_project_rooms_owner_all" on public.ai_project_rooms;
drop policy if exists "ai_projects_owner_all" on public.ai_projects;

drop function if exists public.claim_hfd_ai_project_deletion(uuid, uuid);
drop function if exists public.hfd_delete_ai_project_with_cleanup(uuid, uuid, text[], uuid[], uuid[]);
drop function if exists public.hfd_ai_project_deletion_ready();
drop function if exists public.claim_ai_project_file(uuid);
drop function if exists public.hfd_ai_project_files_touch_project();
drop function if exists public.hfd_ai_project_files_touch_updated_at();
drop function if exists public.hfd_ai_projects_reopen_on_room_change();
drop function if exists public.hfd_ai_projects_touch_updated_at();

alter table if exists public.ai_project_files
  drop constraint if exists ai_project_files_pkey,
  drop constraint if exists ai_project_files_user_id_fkey,
  drop constraint if exists ai_project_files_original_name_check,
  drop constraint if exists ai_project_files_mime_type_check,
  drop constraint if exists ai_project_files_extension_check,
  drop constraint if exists ai_project_files_size_bytes_check,
  drop constraint if exists ai_project_files_sha256_check,
  drop constraint if exists ai_project_files_status_check,
  drop constraint if exists ai_project_files_stage_check,
  drop constraint if exists ai_project_files_classification_check,
  drop constraint if exists ai_project_files_classification_confidence_check,
  drop constraint if exists ai_project_files_attempt_count_check,
  drop constraint if exists ai_project_files_project_id_user_id_fkey,
  drop constraint if exists ai_project_files_room_id_project_id_user_id_fkey,
  drop constraint if exists ai_project_files_storage_path_key,
  drop constraint if exists ai_project_files_project_id_user_id_sha256_key;

alter table if exists public.ai_project_rooms
  drop constraint if exists ai_project_rooms_pkey,
  drop constraint if exists ai_project_rooms_user_id_fkey,
  drop constraint if exists ai_project_rooms_name_check,
  drop constraint if exists ai_project_rooms_room_type_check,
  drop constraint if exists ai_project_rooms_status_check,
  drop constraint if exists ai_project_rooms_project_id_user_id_fkey;

alter table if exists public.ai_projects
  drop constraint if exists ai_projects_pkey,
  drop constraint if exists ai_projects_user_id_fkey,
  drop constraint if exists ai_projects_project_type_check,
  drop constraint if exists ai_projects_name_check,
  drop constraint if exists ai_projects_description_check,
  drop constraint if exists ai_projects_status_check,
  drop constraint if exists ai_projects_completion_status_check,
  drop constraint if exists ai_projects_id_user_id_key;

alter table if exists public.ai_project_deletion_jobs
  drop constraint if exists ai_project_deletion_jobs_pkey,
  drop constraint if exists ai_project_deletion_jobs_status_check,
  drop constraint if exists ai_project_deletion_jobs_attempt_count_check;

drop index if exists public.ai_project_files_owner_project_idx;
drop index if exists public.ai_project_files_room_idx;
drop index if exists public.ai_project_files_queue_idx;
drop index if exists public.ai_project_files_lease_idx;
drop index if exists public.ai_project_rooms_owner_project_unique_idx;
drop index if exists public.ai_project_rooms_owner_project_idx;
drop index if exists public.ai_projects_user_updated_idx;
drop index if exists public.ai_project_deletion_jobs_pending_idx;

drop table if exists public.ai_project_files;
drop table if exists public.ai_project_rooms;
drop table if exists public.ai_projects;
drop table if exists public.ai_project_deletion_jobs;

commit;


-- ===== 202612250001_hfd_designer_new_architecture.sql =====
-- Independent HFD Designer architecture. No legacy ai_* Designer tables are used.

begin;

create table if not exists public.designer_projects (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  name text not null default 'Untitled space',
  workflow text not null check (workflow in ('photo','floor-plan')),
  status text not null default 'active' check (status in ('active','archived')),
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.designer_assets (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.designer_projects(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  kind text not null check (kind in ('source','preview','master','floor-plan')),
  storage_bucket text not null default 'hfd-ai-private',
  storage_path text not null,
  mime_type text not null,
  size_bytes bigint not null check (size_bytes >= 0),
  sha256 text,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create table if not exists public.designer_rooms (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.designer_projects(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  name text not null default 'Room',
  room_type text not null default 'Other',
  polygon jsonb not null default '[]'::jsonb,
  measurements jsonb not null default '{}'::jsonb,
  confidence numeric(5,4) not null default 0,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.designer_generations (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.designer_projects(id) on delete cascade,
  room_id uuid references public.designer_rooms(id) on delete set null,
  user_id uuid not null references public.profiles(id) on delete cascade,
  status text not null default 'queued' check (status in ('queued','processing','completed','failed','cancelled')),
  configuration jsonb not null default '{}'::jsonb,
  source_asset_id uuid references public.designer_assets(id) on delete set null,
  preview_asset_id uuid references public.designer_assets(id) on delete set null,
  master_asset_id uuid references public.designer_assets(id) on delete set null,
  provider text,
  model text,
  error_message text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.designer_access_records (
  id uuid primary key default gen_random_uuid(),
  generation_id uuid not null references public.designer_generations(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  access_kind text not null check (access_kind in ('preview','download')),
  entitlement text not null check (entitlement in ('free','premium')),
  granted boolean not null default false,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create table if not exists public.designer_subscriptions (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  plan text not null default 'free' check (plan in ('free','premium')),
  status text not null default 'inactive' check (status in ('inactive','active','cancelled','expired')),
  expires_at timestamptz,
  provider text,
  provider_subscription_id text,
  metadata jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

create index if not exists designer_projects_owner_idx
  on public.designer_projects (user_id, created_at desc);
create index if not exists designer_assets_project_idx
  on public.designer_assets (project_id, kind, created_at desc);
create index if not exists designer_rooms_project_idx
  on public.designer_rooms (project_id, created_at);
create index if not exists designer_generations_owner_idx
  on public.designer_generations (user_id, created_at desc);
create index if not exists designer_access_generation_idx
  on public.designer_access_records (generation_id, created_at desc);

alter table public.designer_projects enable row level security;
alter table public.designer_assets enable row level security;
alter table public.designer_rooms enable row level security;
alter table public.designer_generations enable row level security;
alter table public.designer_access_records enable row level security;
alter table public.designer_subscriptions enable row level security;

drop policy if exists "designer_projects_owner_all" on public.designer_projects;
create policy "designer_projects_owner_all" on public.designer_projects
  for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());

drop policy if exists "designer_assets_owner_all" on public.designer_assets;
create policy "designer_assets_owner_all" on public.designer_assets
  for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());

drop policy if exists "designer_rooms_owner_all" on public.designer_rooms;
create policy "designer_rooms_owner_all" on public.designer_rooms
  for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());

drop policy if exists "designer_generations_owner_all" on public.designer_generations;
create policy "designer_generations_owner_all" on public.designer_generations
  for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());

drop policy if exists "designer_access_records_owner_all" on public.designer_access_records;
create policy "designer_access_records_owner_all" on public.designer_access_records
  for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());

drop policy if exists "designer_subscriptions_owner_select" on public.designer_subscriptions;
create policy "designer_subscriptions_owner_select" on public.designer_subscriptions
  for select to authenticated using (user_id = auth.uid());

grant select, insert, update, delete on public.designer_projects to authenticated;
grant select, insert, update, delete on public.designer_assets to authenticated;
grant select, insert, update, delete on public.designer_rooms to authenticated;
grant select, insert, update, delete on public.designer_generations to authenticated;
grant select, insert, update, delete on public.designer_access_records to authenticated;
grant select on public.designer_subscriptions to authenticated;
grant all on public.designer_projects to service_role;
grant all on public.designer_assets to service_role;
grant all on public.designer_rooms to service_role;
grant all on public.designer_generations to service_role;
grant all on public.designer_access_records to service_role;
grant all on public.designer_subscriptions to service_role;

commit;