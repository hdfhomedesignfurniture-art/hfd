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
