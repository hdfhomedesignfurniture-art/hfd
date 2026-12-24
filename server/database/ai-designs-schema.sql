-- Optional future Supabase/PostgreSQL persistence schema.
-- The current HFD storefront uses browser-only demo accounts, so this schema
-- is intentionally NOT auto-applied and no existing tables are modified.
create table if not exists public.ai_designs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  title text not null default 'My AI room design',
  room_type text not null,
  design_style text not null,
  color_palette text,
  original_image_path text not null,
  current_image_path text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.ai_design_versions (
  id uuid primary key default gen_random_uuid(),
  design_id uuid not null references public.ai_designs(id) on delete cascade,
  version_number integer not null,
  image_path text not null,
  refinement_prompt text,
  created_at timestamptz not null default now(),
  unique (design_id, version_number)
);

create table if not exists public.ai_design_products (
  design_id uuid not null references public.ai_designs(id) on delete cascade,
  product_id text not null,
  match_type text not null default 'suggested' check (match_type in ('exact', 'suggested')),
  created_at timestamptz not null default now(),
  primary key (design_id, product_id)
);

alter table public.ai_designs enable row level security;
alter table public.ai_design_versions enable row level security;
alter table public.ai_design_products enable row level security;
create policy "Owners manage their AI designs" on public.ai_designs
  for all using (auth.uid() = user_id) with check (auth.uid() = user_id);
create policy "Owners manage versions of their designs" on public.ai_design_versions
  for all using (exists (select 1 from public.ai_designs d where d.id = design_id and d.user_id = auth.uid()))
  with check (exists (select 1 from public.ai_designs d where d.id = design_id and d.user_id = auth.uid()));
create policy "Owners manage products on their designs" on public.ai_design_products
  for all using (exists (select 1 from public.ai_designs d where d.id = design_id and d.user_id = auth.uid()))
  with check (exists (select 1 from public.ai_designs d where d.id = design_id and d.user_id = auth.uid()));
