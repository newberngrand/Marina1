-- 075: Document Library (library.html) for the board and admins.
--
-- * Board members and admins upload documents and new versions of them.
-- * Who can see a document:
--     board_admins  board members and admins (every admin upload is this)
--     board         board members only: admins who are not on the board can't list it, read
--                   its versions, approvals or history, or open its files, even with a link.
--   The board always sees everything. Only a board member can change a document's visibility.
-- * Approvals: pick approvers (board members; admins too when admins can see the document), how
--   many must approve (everyone / a majority / any one), a due date and reminder days. A new
--   version restarts the review. Approved documents can be published to Marina Documents.
-- * Keeping current: an owner, an effective date and a "review by" date. The owner gets reminder
--   emails before (60/30/7/0 days, adjustable) and weekly for 8 weeks after it goes overdue.
-- * Files live in their own private "library" bucket (not marina-docs, which admins can read).
-- Reminder and notification emails are sent by the "library" edge function.

/* ---------- helpers ---------- */

-- The caller's slip for library purposes: their board slip if they are on the board, else their own.
create or replace function public.lib_my_slip()
returns text language sql stable security definer set search_path = '' as $$
  select coalesce(public.my_board_slip(),
                  (select m.slip from public.members m where m.user_id = (select auth.uid()) and m.active limit 1))
$$;

create or replace function public.lib_name(p_slip text)
returns text language sql stable security definer set search_path = '' as $$
  select coalesce(nullif(trim(m.board_name), ''), nullif(trim(split_part(m.owner_name, ',', 1)), ''), m.slip)
  from public.members m where m.slip = p_slip
$$;

-- Board members and admins: the people who can own or approve library documents.
create or replace function public.lib_people()
returns table (slip text, name text, is_board boolean, is_admin boolean)
language sql stable security definer set search_path = '' as $$
  select m.slip, public.lib_name(m.slip), m.is_board, (m.is_admin or m.admin_rights)
  from public.members m
  where m.active and (m.is_board or m.is_admin or m.admin_rights)
    and (public.is_board() or public.is_admin())
  order by m.is_board desc, 2
$$;

/* ---------- tables ---------- */

create table if not exists public.lib_docs (
  id               uuid primary key default gen_random_uuid(),
  title            text not null check (length(trim(title)) between 1 and 200),
  description      text not null default '' check (length(description) <= 2000),
  category         text not null default 'other' check (category in
                   ('bylaws', 'rules', 'policies', 'financials', 'insurance', 'permits', 'contracts', 'forms', 'minutes', 'plans', 'other')),
  visibility       text not null default 'board_admins' check (visibility in ('board', 'board_admins')),
  status           text not null default 'draft' check (status in ('draft', 'in_review', 'approved', 'archived')),
  owner_slip       text,
  effective_date   date,
  review_by        date,
  update_reminders int[] not null default '{60,30,7,0}'
                   check (cardinality(update_reminders) <= 8 and 0 <= all (update_reminders) and 400 >= all (update_reminders)),
  approval_rule    text not null default 'all' check (approval_rule in ('all', 'majority', 'one')),
  review_due       date,
  review_reminders int[] not null default '{3,1,0}'
                   check (cardinality(review_reminders) <= 8 and 0 <= all (review_reminders) and 60 >= all (review_reminders)),
  current_version  int not null default 0,
  approved_at      timestamptz,
  approved_version int,
  published_document_id uuid references public.documents (id) on delete set null,
  created_by_slip  text,
  created_by_name  text,
  created_as       text check (created_as in ('board', 'admin')),
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);
create index if not exists lib_docs_status on public.lib_docs (status, review_by);

create table if not exists public.lib_versions (
  id               uuid primary key default gen_random_uuid(),
  doc_id           uuid not null references public.lib_docs (id) on delete cascade,
  version          int not null,
  storage_path     text not null unique,
  file_name        text not null,
  mime_type        text not null default '',
  size_bytes       bigint not null default 0,
  note             text not null default '' check (length(note) <= 1000),
  uploaded_by_slip text,
  uploaded_by_name text,
  uploaded_at      timestamptz not null default now(),
  unique (doc_id, version)
);

create table if not exists public.lib_approvers (
  id              uuid primary key default gen_random_uuid(),
  doc_id          uuid not null references public.lib_docs (id) on delete cascade,
  slip            text not null,
  name            text not null default '',
  decision        text check (decision in ('approved', 'changes', 'rejected')),
  comment         text check (length(comment) <= 4000),
  decided_version int,
  decided_at      timestamptz,
  notified_at     timestamptz,
  added_at        timestamptz not null default now(),
  unique (doc_id, slip)
);

create table if not exists public.lib_history (
  id      uuid primary key default gen_random_uuid(),
  doc_id  uuid not null references public.lib_docs (id) on delete cascade,
  at      timestamptz not null default now(),
  slip    text,
  name    text,
  action  text not null,
  detail  text not null default ''
);
create index if not exists lib_history_doc on public.lib_history (doc_id, at desc);

-- Reminder emails already sent (each goes out once). The key includes the date it was for, so
-- moving a due date or review-by date starts that document's reminders afresh.
create table if not exists public.lib_reminders_sent (
  doc_id  uuid not null references public.lib_docs (id) on delete cascade,
  kind    text not null check (kind in ('review', 'update')),
  slip    text not null,
  key     text not null,
  sent_at timestamptz not null default now(),
  primary key (doc_id, kind, slip, key)
);

/* ---------- who can see what ---------- */

create or replace function public.lib_can_see(p_doc uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.lib_docs d where d.id = p_doc
                 and (public.is_board() or (public.is_admin() and d.visibility = 'board_admins')))
$$;

-- Storage paths are "<doc id>/<file>": only people who can see that document can touch its files.
create or replace function public.lib_can_see_path(p_name text)
returns boolean language sql stable security definer set search_path = '' as $$
  select case when split_part(p_name, '/', 1) ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
              then public.lib_can_see(split_part(p_name, '/', 1)::uuid) else false end
$$;

alter table public.lib_docs enable row level security;
alter table public.lib_versions enable row level security;
alter table public.lib_approvers enable row level security;
alter table public.lib_history enable row level security;
alter table public.lib_reminders_sent enable row level security;

drop policy if exists lib_docs_read on public.lib_docs;
create policy lib_docs_read on public.lib_docs for select to authenticated
  using ((select public.is_board()) or ((select public.is_admin()) and visibility = 'board_admins'));
drop policy if exists lib_docs_insert on public.lib_docs;
create policy lib_docs_insert on public.lib_docs for insert to authenticated
  with check ((select public.is_board()) or ((select public.is_admin()) and visibility = 'board_admins'));
drop policy if exists lib_docs_update on public.lib_docs;
create policy lib_docs_update on public.lib_docs for update to authenticated
  using ((select public.is_board()) or ((select public.is_admin()) and visibility = 'board_admins'))
  with check ((select public.is_board()) or ((select public.is_admin()) and visibility = 'board_admins'));
-- Board members can delete any document; an admin only one they added themselves.
drop policy if exists lib_docs_delete on public.lib_docs;
create policy lib_docs_delete on public.lib_docs for delete to authenticated
  using ((select public.is_board())
         or ((select public.is_admin()) and visibility = 'board_admins' and created_as = 'admin'
             and created_by_slip = (select public.lib_my_slip())));

revoke all on public.lib_docs from anon, authenticated;
grant select, delete on public.lib_docs to authenticated;
grant insert (title, description, category, visibility, owner_slip, effective_date, review_by, update_reminders,
              approval_rule, review_due, review_reminders) on public.lib_docs to authenticated;
grant update (title, description, category, visibility, owner_slip, effective_date, review_by, update_reminders,
              approval_rule, review_due, review_reminders) on public.lib_docs to authenticated;

drop policy if exists lib_versions_read on public.lib_versions;
create policy lib_versions_read on public.lib_versions for select to authenticated using ((select public.lib_can_see(doc_id)));
drop policy if exists lib_approvers_read on public.lib_approvers;
create policy lib_approvers_read on public.lib_approvers for select to authenticated using ((select public.lib_can_see(doc_id)));
drop policy if exists lib_history_read on public.lib_history;
create policy lib_history_read on public.lib_history for select to authenticated using ((select public.lib_can_see(doc_id)));
revoke all on public.lib_versions, public.lib_approvers, public.lib_history, public.lib_reminders_sent from anon, authenticated;
grant select on public.lib_versions, public.lib_approvers, public.lib_history to authenticated;

/* ---------- guards ---------- */

create or replace function public.lib_log(p_doc uuid, p_action text, p_detail text default '')
returns void language sql security definer set search_path = '' as $$
  insert into public.lib_history (doc_id, slip, name, action, detail)
  values (p_doc, public.lib_my_slip(), public.lib_name(public.lib_my_slip()), p_action, coalesce(p_detail, ''))
$$;
revoke all on function public.lib_log(uuid, text, text) from public, anon, authenticated;

create or replace function public.lib_docs_guard()
returns trigger language plpgsql security definer set search_path = '' as $$
declare who uuid := auth.uid(); p record;
begin
  if tg_op = 'INSERT' then
    new.created_by_slip := public.lib_my_slip();
    new.created_by_name := public.lib_name(new.created_by_slip);
    new.created_as := case when public.is_board() then 'board' else 'admin' end;
    new.status := 'draft'; new.current_version := 0;
    new.approved_at := null; new.approved_version := null; new.published_document_id := null;
    if not public.is_board() and new.visibility <> 'board_admins' then
      raise exception 'Only board members can make a document board-only.';
    end if;
  elsif new.visibility is distinct from old.visibility and who is not null and not public.is_board() then
    raise exception 'Only board members can change who can see a document.';
  end if;
  if new.owner_slip is not null and (tg_op = 'INSERT' or new.owner_slip is distinct from old.owner_slip
                                     or new.visibility is distinct from old.visibility) then
    select m.is_board, (m.is_admin or m.admin_rights) adm into p from public.members m where m.slip = new.owner_slip and m.active;
    if p is null or not (p.is_board or (p.adm and new.visibility = 'board_admins')) then
      raise exception '%', case when new.visibility = 'board'
        then 'A board-only document must be owned by a board member. Pick a board member as the owner first.'
        else 'The owner must be a board member or an admin.' end;
    end if;
  end if;
  new.title := trim(new.title);
  new.updated_at := now();
  return new;
end $$;
drop trigger if exists lib_docs_guard on public.lib_docs;
create trigger lib_docs_guard before insert or update on public.lib_docs
  for each row execute function public.lib_docs_guard();

-- Log changes, and when a document becomes board-only, drop approvers who are not on the board.
create or replace function public.lib_docs_after()
returns trigger language plpgsql security definer set search_path = '' as $$
declare n int;
begin
  if tg_op = 'INSERT' then
    perform public.lib_log(new.id, 'created', case new.visibility when 'board' then 'Board only' else 'Board and admins' end);
    return null;
  end if;
  if new.visibility is distinct from old.visibility then
    perform public.lib_log(new.id, 'visibility', case new.visibility when 'board' then 'Now board only' else 'Now board and admins' end);
    if new.visibility = 'board' then
      delete from public.lib_approvers a where a.doc_id = new.id
        and not exists (select 1 from public.members m where m.slip = a.slip and m.is_board and m.active);
      get diagnostics n = row_count;
      if n > 0 then perform public.lib_log(new.id, 'approvers', n || ' non-board approver' || case when n = 1 then '' else 's' end || ' removed'); end if;
    end if;
  end if;
  if new.review_by is distinct from old.review_by then
    perform public.lib_log(new.id, 'review_by', coalesce('Review by ' || to_char(new.review_by, 'FMMonth FMDD, YYYY'), 'Review date cleared'));
  end if;
  if new.owner_slip is distinct from old.owner_slip then
    perform public.lib_log(new.id, 'owner', coalesce('Owner: ' || public.lib_name(new.owner_slip), 'No owner'));
  end if;
  return null;
end $$;
drop trigger if exists lib_docs_after on public.lib_docs;
create trigger lib_docs_after after insert or update on public.lib_docs
  for each row execute function public.lib_docs_after();

/* ---------- actions (called from library.html) ---------- */

create or replace function public.lib_doc_for_update(p_doc uuid)
returns public.lib_docs language plpgsql security definer set search_path = '' as $$
declare d public.lib_docs;
begin
  if not public.lib_can_see(p_doc) then raise exception 'That document doesn''t exist or you can''t see it.'; end if;
  select * into d from public.lib_docs where id = p_doc for update;
  return d;
end $$;
revoke all on function public.lib_doc_for_update(uuid) from public, anon, authenticated;

-- After the file is uploaded to library/<doc id>/..., record it as the next version.
create or replace function public.lib_add_version(p_doc uuid, p_path text, p_name text, p_mime text, p_size bigint, p_note text)
returns int language plpgsql security definer set search_path = '' as $$
declare d public.lib_docs := public.lib_doc_for_update(p_doc); v int; me text := public.lib_my_slip();
begin
  if split_part(p_path, '/', 1) <> p_doc::text then raise exception 'That file is in the wrong place.'; end if;
  if not exists (select 1 from storage.objects o where o.bucket_id = 'library' and o.name = p_path) then
    raise exception 'The file didn''t finish uploading. Please try again.';
  end if;
  v := d.current_version + 1;
  insert into public.lib_versions (doc_id, version, storage_path, file_name, mime_type, size_bytes, note, uploaded_by_slip, uploaded_by_name)
  values (p_doc, v, p_path, left(coalesce(nullif(trim(p_name), ''), 'document'), 200), coalesce(p_mime, ''), coalesce(p_size, 0),
          left(coalesce(trim(p_note), ''), 1000), me, public.lib_name(me));
  update public.lib_docs set current_version = v,
         status = case when status = 'approved' then 'draft' else status end
   where id = p_doc;
  perform public.lib_log(p_doc, 'version', 'Version ' || v || coalesce(': ' || nullif(trim(p_note), ''), ''));
  if d.status = 'in_review' then
    update public.lib_approvers set decision = null, comment = null, decided_version = null, decided_at = null, notified_at = null
     where doc_id = p_doc;
    perform public.lib_log(p_doc, 'review_restarted', 'New version, so everyone is asked to review again');
  end if;
  return v;
end $$;

-- Who approves, how many must approve, by when, and the reminder days.
create or replace function public.lib_set_review(p_doc uuid, p_slips text[], p_rule text, p_due date, p_reminders int[])
returns void language plpgsql security definer set search_path = '' as $$
declare d public.lib_docs := public.lib_doc_for_update(p_doc); bad text;
begin
  if d.status = 'archived' then raise exception 'Unarchive the document first.'; end if;
  p_slips := array(select distinct upper(trim(s)) from unnest(coalesce(p_slips, '{}')) s where trim(s) <> '');
  select string_agg(s, ', ') into bad from unnest(p_slips) s
   where not exists (select 1 from public.members m where m.slip = s and m.active
                     and (m.is_board or ((m.is_admin or m.admin_rights) and d.visibility = 'board_admins')));
  if bad is not null then
    raise exception '% can''t approve this document (approvers must be board members%).', bad,
      case when d.visibility = 'board_admins' then ' or admins' else ', because it is board only' end;
  end if;
  delete from public.lib_approvers where doc_id = p_doc and slip <> all (p_slips);
  insert into public.lib_approvers (doc_id, slip, name)
  select p_doc, s, public.lib_name(s) from unnest(p_slips) s
  on conflict (doc_id, slip) do nothing;
  update public.lib_docs set approval_rule = coalesce(p_rule, approval_rule), review_due = p_due,
         review_reminders = coalesce(p_reminders, review_reminders)
   where id = p_doc;
  perform public.lib_check_approved(p_doc);
end $$;

-- Approved once enough approvers have approved the current version.
create or replace function public.lib_check_approved(p_doc uuid)
returns boolean language plpgsql security definer set search_path = '' as $$
declare d public.lib_docs; total int; yes int; done boolean;
begin
  select * into d from public.lib_docs where id = p_doc;
  if d.status <> 'in_review' then return false; end if;
  select count(*), count(*) filter (where decision = 'approved' and decided_version = d.current_version)
    into total, yes from public.lib_approvers where doc_id = p_doc;
  done := total > 0 and case d.approval_rule when 'all' then yes = total when 'majority' then yes * 2 > total else yes >= 1 end;
  if done then
    update public.lib_docs set status = 'approved', approved_at = now(), approved_version = current_version where id = p_doc;
    insert into public.lib_history (doc_id, slip, name, action, detail)
    values (p_doc, null, null, 'approved', 'Version ' || d.current_version || ' approved (' || yes || ' of ' || total || ')');
  end if;
  return done;
end $$;
revoke all on function public.lib_check_approved(uuid) from public, anon, authenticated;

create or replace function public.lib_start_review(p_doc uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare d public.lib_docs := public.lib_doc_for_update(p_doc);
begin
  if d.current_version = 0 then raise exception 'Upload the document first.'; end if;
  if d.status = 'archived' then raise exception 'Unarchive the document first.'; end if;
  if d.status = 'in_review' then raise exception 'This document is already under review.'; end if;
  if not exists (select 1 from public.lib_approvers where doc_id = p_doc) then raise exception 'Choose at least one approver.'; end if;
  update public.lib_approvers set decision = null, comment = null, decided_version = null, decided_at = null, notified_at = null where doc_id = p_doc;
  update public.lib_docs set status = 'in_review' where id = p_doc;
  perform public.lib_log(p_doc, 'review_started', 'Version ' || d.current_version || coalesce(', due ' || to_char(d.review_due, 'FMMonth FMDD, YYYY'), ''));
end $$;

create or replace function public.lib_cancel_review(p_doc uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare d public.lib_docs := public.lib_doc_for_update(p_doc);
begin
  if d.status <> 'in_review' then raise exception 'This document isn''t under review.'; end if;
  update public.lib_docs set status = 'draft' where id = p_doc;
  perform public.lib_log(p_doc, 'review_cancelled', '');
end $$;

create or replace function public.lib_respond(p_doc uuid, p_decision text, p_comment text)
returns boolean language plpgsql security definer set search_path = '' as $$
declare d public.lib_docs := public.lib_doc_for_update(p_doc); me text := public.lib_my_slip(); c text := nullif(trim(coalesce(p_comment, '')), '');
begin
  if d.status <> 'in_review' then raise exception 'This document isn''t waiting for approval.'; end if;
  if not exists (select 1 from public.lib_approvers where doc_id = p_doc and slip = me) then
    raise exception 'You aren''t on the approver list for this document.';
  end if;
  if p_decision not in ('approved', 'changes', 'rejected') then raise exception 'Please choose a response.'; end if;
  if p_decision <> 'approved' and c is null then raise exception 'Please add a comment saying why.'; end if;
  if length(c) > 4000 then raise exception 'Please keep comments under 4,000 characters.'; end if;
  update public.lib_approvers set decision = p_decision, comment = c, decided_version = d.current_version, decided_at = now()
   where doc_id = p_doc and slip = me;
  perform public.lib_log(p_doc, 'response_' || p_decision, coalesce(c, ''));
  return public.lib_check_approved(p_doc);
end $$;

-- "Still current": confirm without uploading anything, and set the next review date.
create or replace function public.lib_confirm_current(p_doc uuid, p_next date)
returns void language plpgsql security definer set search_path = '' as $$
declare d public.lib_docs := public.lib_doc_for_update(p_doc);
begin
  if p_next is null or p_next <= (now() at time zone 'America/New_York')::date then raise exception 'Pick a next review date in the future.'; end if;
  perform public.lib_log(p_doc, 'confirmed', 'Confirmed still current');
  update public.lib_docs set review_by = p_next where id = p_doc;
end $$;

create or replace function public.lib_archive(p_doc uuid, p_archive boolean)
returns void language plpgsql security definer set search_path = '' as $$
declare d public.lib_docs := public.lib_doc_for_update(p_doc);
begin
  if p_archive then
    update public.lib_docs set status = 'archived' where id = p_doc;
    perform public.lib_log(p_doc, 'archived', '');
  elsif d.status = 'archived' then
    update public.lib_docs set status = case when approved_version = current_version then 'approved' else 'draft' end where id = p_doc;
    perform public.lib_log(p_doc, 'unarchived', '');
  end if;
end $$;

revoke all on function public.lib_add_version(uuid, text, text, text, bigint, text), public.lib_set_review(uuid, text[], text, date, int[]),
  public.lib_start_review(uuid), public.lib_cancel_review(uuid), public.lib_respond(uuid, text, text),
  public.lib_confirm_current(uuid, date), public.lib_archive(uuid, boolean), public.lib_people(),
  public.lib_my_slip(), public.lib_name(text), public.lib_can_see(uuid), public.lib_can_see_path(text) from public, anon;
grant execute on function public.lib_add_version(uuid, text, text, text, bigint, text), public.lib_set_review(uuid, text[], text, date, int[]),
  public.lib_start_review(uuid), public.lib_cancel_review(uuid), public.lib_respond(uuid, text, text),
  public.lib_confirm_current(uuid, date), public.lib_archive(uuid, boolean), public.lib_people(),
  public.lib_my_slip(), public.lib_name(text), public.lib_can_see(uuid), public.lib_can_see_path(text) to authenticated;

/* ---------- files ---------- */

insert into storage.buckets (id, name, public, file_size_limit)
values ('library', 'library', false, 52428800)
on conflict (id) do nothing;

drop policy if exists lib_files_read on storage.objects;
create policy lib_files_read on storage.objects for select to authenticated
  using (bucket_id = 'library' and (select public.lib_can_see_path(name)));
drop policy if exists lib_files_insert on storage.objects;
create policy lib_files_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'library' and (select public.lib_can_see_path(name)));
drop policy if exists lib_files_delete on storage.objects;
create policy lib_files_delete on storage.objects for delete to authenticated
  using (bucket_id = 'library' and (select public.lib_can_see_path(name)));

/* ---------- reminders ---------- */

-- Reminder emails due now (sent 8 AM to 6 PM Eastern only):
--   review: approvers who haven't responded, N days before the review due date (N from review_reminders)
--   update: the owner (or whoever added it), N days before the review-by date, then weekly for 8 weeks overdue
create or replace function public.lib_reminders_due()
returns table (doc_id uuid, kind text, slip text, key text, label text)
language sql stable security definer set search_path = '' as $$
  with now_et as (select (now() at time zone 'America/New_York') t),
  today as (select t::date d, extract(hour from t) h from now_et),
  rv as (
    select d.id doc_id, 'review'::text kind, a.slip, d.review_due || ':' || n key,
           case when n = 0 then 'due today' when n = 1 then 'due tomorrow' else 'due in ' || n || ' days' end label,
           d.review_due - n remind_on, a.added_at
    from public.lib_docs d join public.lib_approvers a on a.doc_id = d.id and a.decision is null
         , unnest(d.review_reminders) n
    where d.status = 'in_review' and d.review_due is not null
  ),
  up as (
    select d.id, 'update'::text, coalesce(d.owner_slip, d.created_by_slip), d.review_by || ':' || n,
           case when n = 0 then 'due for review today' else 'due for review in ' || n || ' days' end,
           d.review_by - n, d.created_at
    from public.lib_docs d, unnest(d.update_reminders) n
    where d.status <> 'archived' and d.review_by is not null and d.current_version > 0
    union all
    select d.id, 'update', coalesce(d.owner_slip, d.created_by_slip), d.review_by || ':overdue' || w,
           'overdue for review (' || (w * 7) || ' days)', d.review_by + w * 7, d.created_at
    from public.lib_docs d, generate_series(1, 8) w
    where d.status <> 'archived' and d.review_by is not null and d.current_version > 0
  ),
  allr as (select * from rv union all select * from up)
  select r.doc_id, r.kind, r.slip, r.key, r.label
  from allr r, today
  where today.h between 8 and 17
    and r.slip is not null
    and r.remind_on <= today.d
    and r.remind_on >= (r.added_at at time zone 'America/New_York')::date
    and r.remind_on > today.d - 7          -- don't send stale ones from long ago
    and not exists (select 1 from public.lib_reminders_sent s
                    where s.doc_id = r.doc_id and s.kind = r.kind and s.slip = r.slip and s.key = r.key)
$$;
revoke all on function public.lib_reminders_due() from public, anon, authenticated;
grant execute on function public.lib_reminders_due() to service_role;

create or replace function public.lib_cron()
returns void language plpgsql security definer set search_path = '' as $$
declare tok text;
begin
  if not exists (select 1 from public.lib_reminders_due()) then return; end if;
  select cron_token into tok from public.review_secrets where id = 1;
  perform net.http_post(
    url := 'https://afejychfqezorwyqfcsh.supabase.co/functions/v1/library',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-cron-token', tok),
    body := '{"action":"remind"}'::jsonb,
    timeout_milliseconds := 10000);
end $$;
revoke all on function public.lib_cron() from public, anon, authenticated;

select cron.unschedule(jobid) from cron.job where jobname = 'library-reminders';
select cron.schedule('library-reminders', '5 * * * *', 'select public.lib_cron()');

/* ---------- Board button count ---------- */

create or replace function public.board_status()
returns jsonb language sql stable security definer set search_path = ''
as $$
  with me as (select public.my_board_slip() slip),
  c as (
    select
      (select count(*) from public.documents d, me
        where me.slip is not null and d.approval_status = 'pending'
          and not exists (select 1 from public.document_approvals a
                          where a.document_id = d.id and a.slip = me.slip and a.approved_at is not null))
      + (select count(*) from public.minutes_drafts r, me
          where me.slip is not null and r.status = 'submitted' and r.document_id is null
            and not exists (select 1 from public.minutes_approvals a
                            where a.draft_id = r.id and a.slip = me.slip and a.approved_at is not null)) as minutes_pending,
      (select count(*) from public.doc_reviewers p join public.doc_reviews rv on rv.id = p.review_id, me
        where me.slip is not null and rv.board and rv.status = 'open' and p.slip = me.slip and p.decision is null) as docs_pending,
      (select count(*) from public.lib_approvers a join public.lib_docs d on d.id = a.doc_id, me
        where me.slip is not null and d.status = 'in_review' and a.slip = me.slip and a.decision is null) as lib_pending
  )
  select jsonb_build_object(
    'is_board', public.is_board(),
    'is_admin', public.is_admin(),
    'board_slip', (select slip from me),
    'minutes_pending', c.minutes_pending,
    'docs_pending', c.docs_pending,
    'lib_pending', c.lib_pending,
    'pending', c.minutes_pending + c.docs_pending + c.lib_pending)
  from c
$$;
