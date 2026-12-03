-- Delete minutes that are under board review and turned out not to be needed.
-- Only the board member who wrote them (or uploaded the file) can delete them.
-- Approvals and suggestions go with the minutes (on delete cascade).

create or replace function public.minutes_delete_draft(p_draft_id uuid)
returns void language plpgsql security definer set search_path = ''
as $$
declare me text := public.my_board_slip(); r public.minutes_drafts;
begin
  if me is null then raise exception 'Only board members can delete minutes.' using errcode = 'P0001'; end if;
  select * into r from public.minutes_drafts where id = p_draft_id;
  if r.id is null then raise exception 'Those minutes were not found.' using errcode = 'P0001'; end if;
  if r.status = 'published' then raise exception 'These minutes are already published and can''t be deleted here.' using errcode = 'P0001'; end if;
  if not public.minutes_owner_ok(r.created_by) then raise exception 'Only the board member who wrote these minutes can delete them.' using errcode = 'P0001'; end if;
  delete from public.minutes_drafts where id = r.id;
  insert into public.activity_log (user_id, slip, is_member, action, target_type, target_id, target_label)
  values (auth.uid(), public.my_slip(), true, 'minutes_deleted', 'minutes', r.id::text, r.title);
end
$$;

-- Uploaded-file minutes still waiting for approval. Returns the file's storage path so the page can remove the file.
create or replace function public.minutes_delete_upload(p_document_id uuid)
returns text language plpgsql security definer set search_path = ''
as $$
declare me text := public.my_board_slip(); d public.documents;
begin
  if me is null then raise exception 'Only board members can delete minutes.' using errcode = 'P0001'; end if;
  select * into d from public.documents where id = p_document_id;
  if d.id is null or d.approval_status <> 'pending' then raise exception 'Those minutes are not waiting for approval.' using errcode = 'P0001'; end if;
  if d.submitted_by is not null and d.submitted_by <> me then raise exception 'Only the board member who uploaded these minutes can delete them.' using errcode = 'P0001'; end if;
  delete from public.documents where id = d.id;
  insert into public.activity_log (user_id, slip, is_member, action, target_type, target_id, target_label)
  values (auth.uid(), public.my_slip(), true, 'minutes_deleted', 'document', d.id::text, d.title);
  return d.storage_path;
end
$$;

revoke execute on function public.minutes_delete_draft(uuid), public.minutes_delete_upload(uuid) from public, anon;
grant execute on function public.minutes_delete_draft(uuid), public.minutes_delete_upload(uuid) to authenticated;
