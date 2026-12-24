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
