-- Allow the trusted server role to run the read-only deletion prerequisite check.
-- The readiness function only reports whether authenticated owners have DELETE.

begin;

do $$
begin
  if to_regprocedure('public.hfd_ai_project_deletion_ready()') is null then
    raise exception 'Apply supabase/migrations/202612200001_ai_project_deletion.sql before this migration.';
  end if;
end;
$$;

grant execute on function public.hfd_ai_project_deletion_ready() to service_role;

commit;
