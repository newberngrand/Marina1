-- 078: Document Library, "Open for editing online" per document.
-- When it's on, people can edit the document in the browser and approvers can suggest edits.
-- A PDF is turned into an editable copy (a new version) on the page; Word and text files are
-- converted when opened. When it's off, the document is read-only online (files can still be
-- uploaded as new versions), and no one can save suggested edits.

alter table public.lib_docs add column if not exists editable boolean not null default true;
grant insert (editable), update (editable) on public.lib_docs to authenticated;

create or replace function public.lib_suggest(p_doc uuid, p_base int, p_content text, p_note text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare d public.lib_docs := public.lib_doc_for_update(p_doc); me text := public.lib_my_slip(); sid uuid;
begin
  if d.status = 'archived' then raise exception 'Unarchive the document first.'; end if;
  if not d.editable then raise exception 'This document isn''t open for editing online.'; end if;
  if d.current_version = 0 then raise exception 'There''s no version to suggest changes to yet.'; end if;
  if p_base is null or p_base < 1 or p_base > d.current_version then raise exception 'That version doesn''t exist.'; end if;
  if coalesce(trim(p_content), '') = '' then raise exception 'The document is empty.'; end if;
  if length(p_content) > 3000000 then raise exception 'The document is too long to save online.'; end if;
  select id into sid from public.lib_suggestions where doc_id = p_doc and slip = me and status = 'open' for update;
  if sid is null then
    insert into public.lib_suggestions (doc_id, base_version, slip, name, content, note)
    values (p_doc, p_base, me, public.lib_name(me), p_content, left(coalesce(trim(p_note), ''), 1000))
    returning id into sid;
    perform public.lib_log(p_doc, 'suggested', 'Edits to version ' || p_base || coalesce(': ' || nullif(trim(p_note), ''), ''));
  else
    update public.lib_suggestions set base_version = p_base, content = p_content, note = left(coalesce(trim(p_note), ''), 1000), updated_at = now()
     where id = sid;
    perform public.lib_log(p_doc, 'suggestion_updated', 'Edits to version ' || p_base);
  end if;
  return sid;
end $$;

-- Log turning it on or off.
create or replace function public.lib_log_editable()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.editable is distinct from old.editable then
    perform public.lib_log(new.id, 'editable', case when new.editable then 'Open for editing online' else 'Closed to online editing' end);
  end if;
  return null;
end $$;
drop trigger if exists lib_docs_editable on public.lib_docs;
create trigger lib_docs_editable after update of editable on public.lib_docs
  for each row execute function public.lib_log_editable();
