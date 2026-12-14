-- 077: Document Library, editing online.
-- A document can be edited in the browser (library.html). Saving either makes a new version
-- (an .html file in the library bucket, through lib_add_version as before) or a suggestion:
-- an edited copy kept here, under the person's name, that doesn't change the document.
-- Anyone who can see the document can compare a suggestion with the version it was based on,
-- accept it (it becomes the next version, with the usual small fix / big change choice) or
-- decline it. Each person has at most one open suggestion per document; saving again updates it.

create table if not exists public.lib_suggestions (
  id              uuid primary key default gen_random_uuid(),
  doc_id          uuid not null references public.lib_docs (id) on delete cascade,
  base_version    int not null,
  slip            text not null,
  name            text not null default '',
  content         text not null check (length(content) <= 3000000),
  note            text not null default '' check (length(note) <= 1000),
  status          text not null default 'open' check (status in ('open', 'accepted', 'declined', 'withdrawn')),
  decided_by_slip text,
  decided_by_name text,
  decided_at      timestamptz,
  decline_reason  text check (length(decline_reason) <= 1000),
  accepted_version int,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);
create index if not exists lib_suggestions_doc on public.lib_suggestions (doc_id, created_at desc);
create unique index if not exists lib_suggestions_one_open on public.lib_suggestions (doc_id, slip) where status = 'open';

alter table public.lib_suggestions enable row level security;
drop policy if exists lib_suggestions_read on public.lib_suggestions;
create policy lib_suggestions_read on public.lib_suggestions for select to authenticated using ((select public.lib_can_see(doc_id)));
revoke all on public.lib_suggestions from anon, authenticated;
grant select on public.lib_suggestions to authenticated;

-- Save my suggested edits (creates my open suggestion, or updates it).
create or replace function public.lib_suggest(p_doc uuid, p_base int, p_content text, p_note text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare d public.lib_docs := public.lib_doc_for_update(p_doc); me text := public.lib_my_slip(); sid uuid;
begin
  if d.status = 'archived' then raise exception 'Unarchive the document first.'; end if;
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

create or replace function public.lib_withdraw_suggestion(p_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare s public.lib_suggestions;
begin
  select * into s from public.lib_suggestions where id = p_id;
  if s.id is null or not public.lib_can_see(s.doc_id) then raise exception 'That suggestion doesn''t exist.'; end if;
  if s.slip <> public.lib_my_slip() then raise exception 'Only the person who made a suggestion can withdraw it.'; end if;
  if s.status <> 'open' then raise exception 'That suggestion is already closed.'; end if;
  update public.lib_suggestions set status = 'withdrawn', decided_at = now(), decided_by_slip = s.slip, decided_by_name = s.name where id = p_id;
  perform public.lib_log(s.doc_id, 'suggestion_withdrawn', '');
end $$;

create or replace function public.lib_decline_suggestion(p_id uuid, p_reason text)
returns void language plpgsql security definer set search_path = '' as $$
declare s public.lib_suggestions; me text := public.lib_my_slip();
begin
  select * into s from public.lib_suggestions where id = p_id;
  if s.id is null or not public.lib_can_see(s.doc_id) then raise exception 'That suggestion doesn''t exist.'; end if;
  perform public.lib_doc_for_update(s.doc_id);
  if s.status <> 'open' then raise exception 'That suggestion is already closed.'; end if;
  update public.lib_suggestions set status = 'declined', decided_at = now(), decided_by_slip = me, decided_by_name = public.lib_name(me),
         decline_reason = nullif(left(trim(coalesce(p_reason, '')), 1000), '')
   where id = p_id;
  perform public.lib_log(s.doc_id, 'suggestion_declined', s.name || coalesce(': ' || nullif(trim(p_reason), ''), ''));
end $$;

-- Accept: the page uploads the suggestion's content as <doc>/<file>.html first, then calls this.
create or replace function public.lib_accept_suggestion(p_id uuid, p_path text, p_size bigint, p_keep_approvals boolean)
returns int language plpgsql security definer set search_path = '' as $$
declare s public.lib_suggestions; d public.lib_docs; v int; me text := public.lib_my_slip();
begin
  select * into s from public.lib_suggestions where id = p_id;
  if s.id is null or not public.lib_can_see(s.doc_id) then raise exception 'That suggestion doesn''t exist.'; end if;
  d := public.lib_doc_for_update(s.doc_id);
  if s.status <> 'open' then raise exception 'That suggestion is already closed.'; end if;
  if d.status = 'archived' then raise exception 'Unarchive the document first.'; end if;
  if p_path !~* '\.html$' then raise exception 'That file is in the wrong place.'; end if;
  v := public.lib_add_version(s.doc_id, p_path, regexp_replace(p_path, '^.*/\d+-', ''), 'text/html', p_size,
         'Suggested edits by ' || s.name || coalesce(': ' || nullif(s.note, ''), ''), p_keep_approvals);
  update public.lib_suggestions set status = 'accepted', decided_at = now(), decided_by_slip = me, decided_by_name = public.lib_name(me),
         accepted_version = v
   where id = p_id;
  perform public.lib_log(s.doc_id, 'suggestion_accepted', s.name || '''s edits became version ' || v);
  return v;
end $$;

revoke all on function public.lib_suggest(uuid, int, text, text), public.lib_withdraw_suggestion(uuid),
  public.lib_decline_suggestion(uuid, text), public.lib_accept_suggestion(uuid, text, bigint, boolean) from public, anon;
grant execute on function public.lib_suggest(uuid, int, text, text), public.lib_withdraw_suggestion(uuid),
  public.lib_decline_suggestion(uuid, text), public.lib_accept_suggestion(uuid, text, bigint, boolean) to authenticated;
