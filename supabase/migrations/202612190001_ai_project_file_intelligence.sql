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
