-- Files (photos, scans, PDFs, any document) attached to a set of minutes.
-- Board members and admins can add or remove them at any time: while the minutes are a draft,
-- under board review, or after they are approved and published. Members see them once the
-- minutes they belong to are published.
--
-- Minutes written on the website are a minutes_drafts row (draft_id); minutes uploaded as a
-- file are a documents row (document_id). When a written draft is published its document_id
-- is copied onto its attachments, so members can find them from the published minutes.

create table if not exists public.minutes_attachments (
  id uuid primary key default gen_random_uuid(),
  draft_id uuid references public.minutes_drafts(id) on delete cascade,
  document_id uuid references public.documents(id) on delete cascade,
  storage_path text not null unique check (storage_path ~ '^minutes-attachments/'),
  title text not null check (length(trim(title)) between 1 and 200),
  file_name text not null,
  mime_type text,
  size_bytes bigint not null default 0,
  thumb_path text check (thumb_path is null or thumb_path ~ '^minutes-attachments/'),
  added_by text,
  created_at timestamptz not null default now(),
  check (draft_id is not null or document_id is not null)
);
create index if not exists minutes_attachments_draft_idx on public.minutes_attachments (draft_id);
create index if not exists minutes_attachments_doc_idx on public.minutes_attachments (document_id);

alter table public.minutes_attachments enable row level security;

-- Board members and admins: every attachment. Certificated members: attachments of published minutes.
create or replace function public.minutes_attachment_visible(p_draft uuid, p_document uuid)
returns boolean language sql stable security definer set search_path to '' as $$
  select public.is_board() or public.is_admin()
      or (public.my_class() = 'certificated' and exists (
            select 1 from public.documents d
             where d.id = coalesce(p_document, (select md.document_id from public.minutes_drafts md where md.id = p_draft))
               and d.active and d.approval_status = 'approved' and d.category = 'minutes'))
$$;

drop policy if exists minutes_attachments_read on public.minutes_attachments;
create policy minutes_attachments_read on public.minutes_attachments for select to authenticated
  using (public.minutes_attachment_visible(draft_id, document_id));
-- No insert/update/delete policies: changes go through the functions below.

-- Add an attachment (the file is uploaded to storage first).
create or replace function public.minutes_attachment_add(
  p_draft uuid, p_document uuid, p_storage_path text, p_title text, p_file_name text,
  p_mime text default null, p_size bigint default 0, p_thumb text default null)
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

  insert into public.minutes_attachments (draft_id, document_id, storage_path, title, file_name, mime_type, size_bytes, thumb_path, added_by)
  values (dr.id, coalesce(doc.id, dr.document_id), p_storage_path,
          left(coalesce(nullif(trim(p_title), ''), p_file_name, 'Attachment'), 200),
          coalesce(nullif(p_file_name, ''), 'file'), p_mime, coalesce(p_size, 0), nullif(p_thumb, ''), public.my_slip())
  returning * into a;

  insert into public.activity_log (user_id, slip, is_member, action, target_type, target_id, target_label, details)
  values (auth.uid(), public.my_slip(), true, 'minutes_attachment_added', 'minutes', tgt, lbl,
          jsonb_build_object('file', a.file_name, 'title', a.title, 'path', a.storage_path));
  return a;
end $$;

-- Remove an attachment; returns the storage paths so the browser can delete the files.
create or replace function public.minutes_attachment_remove(p_id uuid)
returns text[] language plpgsql security definer set search_path to '' as $$
declare a public.minutes_attachments; lbl text;
begin
  if not (public.is_board() or public.is_admin()) then
    raise exception 'Only board members and admins can remove files from minutes.' using errcode = 'P0001';
  end if;
  select * into a from public.minutes_attachments where id = p_id;
  if a.id is null then raise exception 'That file was not found (it may already be removed).' using errcode = 'P0001'; end if;
  select coalesce((select title from public.minutes_drafts where id = a.draft_id), (select title from public.documents where id = a.document_id)) into lbl;
  delete from public.minutes_attachments where id = a.id;
  insert into public.activity_log (user_id, slip, is_member, action, target_type, target_id, target_label, details)
  values (auth.uid(), public.my_slip(), true, 'minutes_attachment_removed', 'minutes', coalesce(a.draft_id, a.document_id)::text, lbl,
          jsonb_build_object('file', a.file_name, 'title', a.title, 'attachment', to_jsonb(a)));
  return array_remove(array[a.storage_path, a.thumb_path], null);
end $$;

-- When written minutes are published, their attachments follow the published document.
create or replace function public.minutes_attachments_follow_publish()
returns trigger language plpgsql security definer set search_path to '' as $$
begin
  if new.document_id is not null and new.document_id is distinct from old.document_id then
    update public.minutes_attachments set document_id = new.document_id where draft_id = new.id;
  end if;
  return new;
end $$;
drop trigger if exists minutes_attachments_follow on public.minutes_drafts;
create trigger minutes_attachments_follow after update of document_id on public.minutes_drafts
  for each row execute function public.minutes_attachments_follow_publish();

grant execute on function public.minutes_attachment_add(uuid, uuid, text, text, text, text, bigint, text) to authenticated;
grant execute on function public.minutes_attachment_remove(uuid) to authenticated;
revoke execute on function public.minutes_attachments_follow_publish() from public, anon, authenticated;

-- Storage: board members (admins already can) upload and delete files under minutes-attachments/;
-- anyone who can see the attachment can read its file.
drop policy if exists minutes_attach_files_insert on storage.objects;
create policy minutes_attach_files_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'marina-docs' and (storage.foldername(name))[1] = 'minutes-attachments'
              and (select public.is_board() or public.is_admin()));
drop policy if exists minutes_attach_files_delete on storage.objects;
create policy minutes_attach_files_delete on storage.objects for delete to authenticated
  using (bucket_id = 'marina-docs' and (storage.foldername(name))[1] = 'minutes-attachments'
         and (select public.is_board() or public.is_admin()));
drop policy if exists minutes_attach_files_read on storage.objects;
create policy minutes_attach_files_read on storage.objects for select to authenticated
  using (bucket_id = 'marina-docs' and (storage.foldername(name))[1] = 'minutes-attachments'
         and exists (select 1 from public.minutes_attachments a
                      where (a.storage_path = objects.name or a.thumb_path = objects.name)
                        and public.minutes_attachment_visible(a.draft_id, a.document_id)));
