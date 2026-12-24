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
