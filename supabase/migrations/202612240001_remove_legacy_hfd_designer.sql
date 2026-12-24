-- Remove only the legacy HFD Designer / AI Architect database objects.
-- AI Studio creations, generation jobs, storage, and shared tables are preserved.

begin;

drop trigger if exists ai_project_files_touch_updated_at on public.ai_project_files;
drop trigger if exists ai_project_files_touch_project on public.ai_project_files;
drop trigger if exists ai_project_rooms_touch_updated_at on public.ai_project_rooms;
drop trigger if exists ai_project_rooms_reopen_completed_project on public.ai_project_rooms;
drop trigger if exists ai_projects_touch_updated_at on public.ai_projects;

drop policy if exists "ai_project_files_owner_select" on public.ai_project_files;
drop policy if exists "ai_project_rooms_owner_all" on public.ai_project_rooms;
drop policy if exists "ai_projects_owner_all" on public.ai_projects;

drop function if exists public.claim_hfd_ai_project_deletion(uuid, uuid);
drop function if exists public.hfd_delete_ai_project_with_cleanup(uuid, uuid, text[], uuid[], uuid[]);
drop function if exists public.hfd_ai_project_deletion_ready();
drop function if exists public.claim_ai_project_file(uuid);
drop function if exists public.hfd_ai_project_files_touch_project();
drop function if exists public.hfd_ai_project_files_touch_updated_at();
drop function if exists public.hfd_ai_projects_reopen_on_room_change();
drop function if exists public.hfd_ai_projects_touch_updated_at();

alter table if exists public.ai_project_files
  drop constraint if exists ai_project_files_pkey,
  drop constraint if exists ai_project_files_user_id_fkey,
  drop constraint if exists ai_project_files_original_name_check,
  drop constraint if exists ai_project_files_mime_type_check,
  drop constraint if exists ai_project_files_extension_check,
  drop constraint if exists ai_project_files_size_bytes_check,
  drop constraint if exists ai_project_files_sha256_check,
  drop constraint if exists ai_project_files_status_check,
  drop constraint if exists ai_project_files_stage_check,
  drop constraint if exists ai_project_files_classification_check,
  drop constraint if exists ai_project_files_classification_confidence_check,
  drop constraint if exists ai_project_files_attempt_count_check,
  drop constraint if exists ai_project_files_project_id_user_id_fkey,
  drop constraint if exists ai_project_files_room_id_project_id_user_id_fkey,
  drop constraint if exists ai_project_files_storage_path_key,
  drop constraint if exists ai_project_files_project_id_user_id_sha256_key;

alter table if exists public.ai_project_rooms
  drop constraint if exists ai_project_rooms_pkey,
  drop constraint if exists ai_project_rooms_user_id_fkey,
  drop constraint if exists ai_project_rooms_name_check,
  drop constraint if exists ai_project_rooms_room_type_check,
  drop constraint if exists ai_project_rooms_status_check,
  drop constraint if exists ai_project_rooms_project_id_user_id_fkey;

alter table if exists public.ai_projects
  drop constraint if exists ai_projects_pkey,
  drop constraint if exists ai_projects_user_id_fkey,
  drop constraint if exists ai_projects_project_type_check,
  drop constraint if exists ai_projects_name_check,
  drop constraint if exists ai_projects_description_check,
  drop constraint if exists ai_projects_status_check,
  drop constraint if exists ai_projects_completion_status_check,
  drop constraint if exists ai_projects_id_user_id_key;

alter table if exists public.ai_project_deletion_jobs
  drop constraint if exists ai_project_deletion_jobs_pkey,
  drop constraint if exists ai_project_deletion_jobs_status_check,
  drop constraint if exists ai_project_deletion_jobs_attempt_count_check;

drop index if exists public.ai_project_files_owner_project_idx;
drop index if exists public.ai_project_files_room_idx;
drop index if exists public.ai_project_files_queue_idx;
drop index if exists public.ai_project_files_lease_idx;
drop index if exists public.ai_project_rooms_owner_project_unique_idx;
drop index if exists public.ai_project_rooms_owner_project_idx;
drop index if exists public.ai_projects_user_updated_idx;
drop index if exists public.ai_project_deletion_jobs_pending_idx;

drop table if exists public.ai_project_files;
drop table if exists public.ai_project_rooms;
drop table if exists public.ai_projects;
drop table if exists public.ai_project_deletion_jobs;

commit;
