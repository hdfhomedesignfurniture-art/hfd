begin;

drop function if exists public.admin_save_announcement_bar(jsonb, jsonb, uuid);
drop function if exists public.admin_save_announcement_bar(jsonb, jsonb, uuid, uuid[]);

create function public.admin_save_announcement_bar(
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
declare
  announcement record;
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

  if cardinality(p_deleted_ids) > 0 then
    delete from public.announcement_bar_items
    where id = any(p_deleted_ids);
  end if;

  for announcement in
    select entry.id, entry.text, entry.language, entry.is_active, entry.display_order
    from jsonb_to_recordset(p_announcements) as entry(
      id uuid,
      text text,
      language text,
      is_active boolean,
      display_order integer
    )
  loop
    update public.announcement_bar_items
    set text = announcement.text,
        language = announcement.language,
        is_active = announcement.is_active,
        display_order = announcement.display_order,
        updated_at = now()
    where id = announcement.id;

    if not found then
      insert into public.announcement_bar_items (
        id, text, language, is_active, display_order, updated_at
      )
      values (
        announcement.id,
        announcement.text,
        announcement.language,
        announcement.is_active,
        announcement.display_order,
        now()
      );
    end if;
  end loop;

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
