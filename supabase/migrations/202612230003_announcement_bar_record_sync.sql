begin;

drop function if exists public.admin_save_announcement_bar(jsonb, jsonb, uuid);

create or replace function public.admin_save_announcement_bar(
  p_announcements jsonb,
  p_settings jsonb,
  p_updated_by uuid,
  p_deleted_ids uuid[]
)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if jsonb_typeof(p_announcements) is distinct from 'array' then
    raise exception 'Announcements must be an array.';
  end if;

  if p_deleted_ids is null then
    raise exception 'Deleted announcement IDs must be provided explicitly.';
  end if;

  if exists (
    select 1
    from jsonb_to_recordset(p_announcements) as entry(id uuid)
    where entry.id = any(p_deleted_ids)
  ) then
    raise exception 'An announcement cannot be both saved and deleted.';
  end if;

  delete from public.announcement_bar_items
  where id = any(p_deleted_ids);

  insert into public.announcement_bar_items (id, text, language, is_active, display_order, updated_at)
  select entry.id, entry.text, entry.language, entry.is_active, entry.display_order, now()
  from jsonb_to_recordset(p_announcements) as entry(
    id uuid,
    text text,
    language text,
    is_active boolean,
    display_order integer
  )
  on conflict (id) do update set
    text = excluded.text,
    language = excluded.language,
    is_active = excluded.is_active,
    display_order = excluded.display_order,
    updated_at = excluded.updated_at;

  insert into public.announcement_bar_settings (
    id, duration_seconds, direction, is_animated, pause_on_hover, updated_by, updated_at
  )
  values (
    true,
    (p_settings->>'duration_seconds')::integer,
    p_settings->>'direction',
    (p_settings->>'is_animated')::boolean,
    (p_settings->>'pause_on_hover')::boolean,
    p_updated_by,
    now()
  )
  on conflict (id) do update set
    duration_seconds = excluded.duration_seconds,
    direction = excluded.direction,
    is_animated = excluded.is_animated,
    pause_on_hover = excluded.pause_on_hover,
    updated_by = excluded.updated_by,
    updated_at = excluded.updated_at;
end;
$$;

revoke all on function public.admin_save_announcement_bar(jsonb, jsonb, uuid, uuid[]) from public, anon, authenticated;
grant execute on function public.admin_save_announcement_bar(jsonb, jsonb, uuid, uuid[]) to service_role;

notify pgrst, 'reload schema';

commit;
