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
