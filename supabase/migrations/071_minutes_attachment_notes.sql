-- A note with each file attached to minutes (what it is, why it is attached).
-- Written when the file is attached and editable at any time by board members and admins;
-- members see it with the file once the minutes are published.

alter table public.minutes_attachments add column if not exists note text
  check (note is null or length(note) <= 2000);

drop function if exists public.minutes_attachment_add(uuid, uuid, text, text, text, text, bigint, text);
create or replace function public.minutes_attachment_add(
  p_draft uuid, p_document uuid, p_storage_path text, p_title text, p_file_name text,
  p_mime text default null, p_size bigint default 0, p_thumb text default null, p_note text default null)
returns public.minutes_attachments language plpgsql security definer set search_path to '' as $$
declare a public.minutes_attachments; dr public.minutes_drafts; doc public.documents; lbl text; tgt text;
begin
  if not (public.is_board() or public.is_admin()) then
    raise exception 'Only board members and admins can attach files to minutes.' using errcode = 'P0001';
  end if;
  if (p_draft is null) = (p_document is null) then raise exception 'Choose one set of minutes.' using errcode = 'P0001'; end if;
  if p_draft is not null then
    select * into dr from public.minutes_drafts where id = p_draft;
    if dr.id is null then raise exception 'Those minutes were not found.' using errcode = 'P0001'; end if;
    lbl := dr.title; tgt := dr.id::text;
  else
    select * into doc from public.documents where id = p_document;
    if doc.id is null or doc.category <> 'minutes' then raise exception 'Those minutes were not found.' using errcode = 'P0001'; end if;
    lbl := doc.title; tgt := doc.id::text;
  end if;
  if p_storage_path is null or p_storage_path !~ '^minutes-attachments/' then raise exception 'Invalid file.' using errcode = 'P0001'; end if;

  insert into public.minutes_attachments (draft_id, document_id, storage_path, title, file_name, mime_type, size_bytes, thumb_path, added_by, note)
  values (dr.id, coalesce(doc.id, dr.document_id), p_storage_path,
          left(coalesce(nullif(trim(p_title), ''), p_file_name, 'Attachment'), 200),
          coalesce(nullif(p_file_name, ''), 'file'), p_mime, coalesce(p_size, 0), nullif(p_thumb, ''), public.my_slip(),
          left(nullif(trim(coalesce(p_note, '')), ''), 2000))
  returning * into a;

  insert into public.activity_log (user_id, slip, is_member, action, target_type, target_id, target_label, details)
  values (auth.uid(), public.my_slip(), true, 'minutes_attachment_added', 'minutes', tgt, lbl,
          jsonb_build_object('file', a.file_name, 'title', a.title, 'path', a.storage_path, 'note', a.note));
  return a;
end $$;
grant execute on function public.minutes_attachment_add(uuid, uuid, text, text, text, text, bigint, text, text) to authenticated;

create or replace function public.minutes_attachment_set_note(p_id uuid, p_note text)
returns public.minutes_attachments language plpgsql security definer set search_path to '' as $$
declare a public.minutes_attachments; old text; lbl text;
begin
  if not (public.is_board() or public.is_admin()) then
    raise exception 'Only board members and admins can change notes on minutes files.' using errcode = 'P0001';
  end if;
  select note into old from public.minutes_attachments where id = p_id;
  update public.minutes_attachments set note = left(nullif(trim(coalesce(p_note, '')), ''), 2000)
   where id = p_id returning * into a;
  if a.id is null then raise exception 'That file was not found (it may have been removed).' using errcode = 'P0001'; end if;
  select coalesce((select title from public.minutes_drafts where id = a.draft_id), (select title from public.documents where id = a.document_id)) into lbl;
  insert into public.activity_log (user_id, slip, is_member, action, target_type, target_id, target_label, details)
  values (auth.uid(), public.my_slip(), true, 'minutes_attachment_note', 'minutes', coalesce(a.draft_id, a.document_id)::text, lbl,
          jsonb_build_object('file', a.file_name, 'old_note', old, 'note', a.note));
  return a;
end $$;
grant execute on function public.minutes_attachment_set_note(uuid, text) to authenticated;
