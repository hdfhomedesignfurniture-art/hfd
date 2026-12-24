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
