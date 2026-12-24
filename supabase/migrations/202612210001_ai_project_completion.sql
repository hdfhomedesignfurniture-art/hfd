-- Persist explicit full or partial project completion without archiving rooms.

begin;

alter table public.ai_projects
  add column if not exists completion_status text not null default 'in_progress';

alter table public.ai_projects
  add column if not exists completion_details jsonb not null default '{}'::jsonb;

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conname = 'ai_projects_completion_status_check'
      and conrelid = 'public.ai_projects'::regclass
  ) then
    alter table public.ai_projects
      add constraint ai_projects_completion_status_check
      check (completion_status in ('in_progress', 'completed', 'partially_completed'));
  end if;
end
$$;

create or replace function public.hfd_ai_projects_reopen_on_room_change()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  update public.ai_projects
  set completion_status = 'in_progress',
      completion_details = '{}'::jsonb
  where id = new.project_id
    and completion_status <> 'in_progress';
  return new;
end;
$$;

drop trigger if exists ai_project_rooms_reopen_completed_project on public.ai_project_rooms;
create trigger ai_project_rooms_reopen_completed_project
after insert or update on public.ai_project_rooms
for each row execute function public.hfd_ai_projects_reopen_on_room_change();

commit;
