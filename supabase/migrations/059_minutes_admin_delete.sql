-- Site admins can delete any minutes under review (or any draft), not just the writer's own.
-- Every deletion is still written to the activity log, with who wrote the minutes.
-- board_status also says whether the viewer is an admin, so the Board page can show Delete.

create or replace function public.minutes_delete_draft(p_draft_id uuid)
returns void language plpgsql security definer set search_path = ''
as $$
declare me text := public.my_board_slip(); adm boolean := public.is_admin(); r public.minutes_drafts;
begin
  if me is null and not adm then raise exception 'Only board members and admins can delete minutes.' using errcode = 'P0001'; end if;
  select * into r from public.minutes_drafts where id = p_draft_id;
  if r.id is null then raise exception 'Those minutes were not found.' using errcode = 'P0001'; end if;
  if r.status = 'published' then raise exception 'These minutes are already published. Delete the published copy on the Admin page under Documents.' using errcode = 'P0001'; end if;
  if not adm and not public.minutes_owner_ok(r.created_by) then raise exception 'Only the board member who wrote these minutes, or an admin, can delete them.' using errcode = 'P0001'; end if;
  delete from public.minutes_drafts where id = r.id;
  insert into public.activity_log (user_id, slip, is_member, action, target_type, target_id, target_label, details)
  values (auth.uid(), public.my_slip(), true, 'minutes_deleted', 'minutes', r.id::text, r.title,
          jsonb_build_object('status', r.status, 'written_by', r.created_by, 'meeting_date', r.meeting_date, 'as_admin', adm and not public.minutes_owner_ok(r.created_by)));
end
$$;

create or replace function public.minutes_delete_upload(p_document_id uuid)
returns text language plpgsql security definer set search_path = ''
as $$
declare me text := public.my_board_slip(); adm boolean := public.is_admin(); d public.documents;
begin
  if me is null and not adm then raise exception 'Only board members and admins can delete minutes.' using errcode = 'P0001'; end if;
  select * into d from public.documents where id = p_document_id;
  if d.id is null or d.approval_status <> 'pending' then raise exception 'Those minutes are not waiting for approval.' using errcode = 'P0001'; end if;
  if not adm and d.submitted_by is not null and d.submitted_by <> me then raise exception 'Only the board member who uploaded these minutes, or an admin, can delete them.' using errcode = 'P0001'; end if;
  delete from public.documents where id = d.id;
  insert into public.activity_log (user_id, slip, is_member, action, target_type, target_id, target_label, details)
  values (auth.uid(), public.my_slip(), true, 'minutes_deleted', 'document', d.id::text, d.title,
          jsonb_build_object('status', 'pending', 'uploaded_by', d.submitted_by, 'file', d.file_name));
  return d.storage_path;
end
$$;

create or replace function public.board_status()
returns jsonb language sql stable security definer set search_path = ''
as $$
  select jsonb_build_object(
    'is_board', public.is_board(),
    'is_admin', public.is_admin(),
    'board_slip', public.my_board_slip(),
    'pending', case when public.is_board() then (
      (select count(*) from public.documents d
        where d.approval_status = 'pending'
          and not exists (select 1 from public.document_approvals a
                          where a.document_id = d.id and a.slip = public.my_board_slip() and a.approved_at is not null))
      + (select count(*) from public.minutes_drafts r
          where r.status = 'submitted' and r.document_id is null
            and not exists (select 1 from public.minutes_approvals a
                            where a.draft_id = r.id and a.slip = public.my_board_slip() and a.approved_at is not null))) else 0 end)
$$;
