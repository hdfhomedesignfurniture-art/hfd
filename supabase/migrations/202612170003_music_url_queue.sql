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
