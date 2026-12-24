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
