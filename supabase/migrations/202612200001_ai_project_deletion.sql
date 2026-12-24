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