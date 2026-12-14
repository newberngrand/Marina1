-- 076: Document Library, round 2.
-- 1. Reminders are a list per document (lib_reminders), each with:
--      when      N days before/after the review-by date or the approval due date, or an exact date
--      at        a time of day (Eastern)
--      who       any mix of: owner, approvers who haven't responded, all approvers, the whole board,
--                specific people ("slip:A12"); people who can't see the document never get one
--      repeat    once, or every N days (up to repeat_max times) until it's done: approval reminders
--                stop when the review ends or the person responds; review-by reminders stop when
--                the review-by date moves (e.g. "Mark as still current") or it's archived
--      message   optional text in the email
--    New documents start with a standard set, which can be removed or changed.
--    (The old update_reminders / review_reminders day lists are no longer used.)
-- 2. Responses are kept per round (lib_responses), and a reviewer can attach a marked-up copy
--    (stored under library/<doc>/markup/...), which doesn't replace the document.
-- 3. A new version can be a "small fix" that keeps approvals given so far (and an approved
--    document stays approved), or a "big change" that asks everyone to approve again.
-- 4. Emails (sent by the library edge function) when a document is fully approved, or when an
--    approver rejects it or asks for changes, to whoever sent it for approval and the owner.

/* ---------- 1. reminders ---------- */

create table if not exists public.lib_reminders (
  id              uuid primary key default gen_random_uuid(),
  doc_id          uuid not null references public.lib_docs (id) on delete cascade,
  anchor          text not null check (anchor in ('review_by', 'review_due', 'date')),
  offset_days     int not null default 0 check (offset_days between -400 and 400),  -- negative = before
  on_date         date,
  send_time       time not null default '09:00',
  recipients      text[] not null check (cardinality(recipients) between 1 and 30),
  repeat_days     int check (repeat_days between 1 and 365),
  repeat_max      int not null default 1 check (repeat_max between 1 and 52),
  message         text not null default '' check (length(message) <= 1000),
  created_by_slip text,
  created_by_name text,
  created_at      timestamptz not null default now(),
  check ((anchor = 'date') = (on_date is not null))
);
create index if not exists lib_reminders_doc on public.lib_reminders (doc_id);

create table if not exists public.lib_reminder_log (
  reminder_id uuid not null references public.lib_reminders (id) on delete cascade,
  slip        text not null,
  key         text not null,
  sent_at     timestamptz not null default now(),
  primary key (reminder_id, slip, key)
);

alter table public.lib_reminders enable row level security;
alter table public.lib_reminder_log enable row level security;
drop policy if exists lib_reminders_read on public.lib_reminders;
create policy lib_reminders_read on public.lib_reminders for select to authenticated using ((select public.lib_can_see(doc_id)));
revoke all on public.lib_reminders, public.lib_reminder_log from anon, authenticated;
grant select on public.lib_reminders to authenticated;

-- Can this person be sent anything about this document?
create or replace function public.lib_person_can_see(p_slip text, p_visibility text)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.members m where m.slip = p_slip and m.active
                 and (m.is_board or ((m.is_admin or m.admin_rights) and p_visibility = 'board_admins')))
$$;
revoke all on function public.lib_person_can_see(text, text) from public, anon, authenticated;

create or replace function public.lib_add_reminder(p_doc uuid, p_anchor text, p_offset int, p_on_date date, p_time time,
                                                   p_recipients text[], p_repeat_days int, p_repeat_max int, p_message text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare d public.lib_docs := public.lib_doc_for_update(p_doc); r text[]; bad text; nid uuid; me text := public.lib_my_slip();
begin
  if p_anchor not in ('review_by', 'review_due', 'date') then raise exception 'Choose when the reminder goes out.'; end if;
  if p_anchor = 'date' and p_on_date is null then raise exception 'Choose the date for the reminder.'; end if;
  r := array(select distinct t from unnest(coalesce(p_recipients, '{}')) t
             where t in ('owner', 'pending', 'approvers', 'board') or t ~ '^slip:[A-Za-z0-9-]{1,20}$');
  if cardinality(r) = 0 then raise exception 'Choose who gets the reminder.'; end if;
  select string_agg(substr(t, 6), ', ') into bad from unnest(r) t
   where t like 'slip:%' and not public.lib_person_can_see(substr(t, 6), d.visibility);
  if bad is not null then raise exception '% can''t see this document, so can''t get reminders about it.', bad; end if;
  if p_repeat_days is not null and (p_repeat_days < 1 or p_repeat_days > 365) then raise exception 'Repeat every 1 to 365 days.'; end if;
  insert into public.lib_reminders (doc_id, anchor, offset_days, on_date, send_time, recipients, repeat_days, repeat_max, message, created_by_slip, created_by_name)
  values (p_doc, p_anchor, case when p_anchor = 'date' then 0 else coalesce(p_offset, 0) end,
          case when p_anchor = 'date' then p_on_date end, coalesce(p_time, '09:00'), r, p_repeat_days,
          case when p_repeat_days is null then 1 else greatest(1, least(coalesce(p_repeat_max, 12), 52)) end,
          left(coalesce(trim(p_message), ''), 1000), me, public.lib_name(me))
  returning id into nid;
  perform public.lib_log(p_doc, 'reminder_added', '');
  return nid;
end $$;

create or replace function public.lib_delete_reminder(p_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare doc uuid;
begin
  select doc_id into doc from public.lib_reminders where id = p_id;
  if doc is null then return; end if;
  perform public.lib_doc_for_update(doc);
  delete from public.lib_reminders where id = p_id;
  perform public.lib_log(doc, 'reminder_removed', '');
end $$;

-- The standard set a new document starts with.
create or replace function public.lib_default_reminders(p_doc uuid)
returns void language sql security definer set search_path = '' as $$
  insert into public.lib_reminders (doc_id, anchor, offset_days, recipients, repeat_days, repeat_max, created_by_name)
  values (p_doc, 'review_by', -30, '{owner}', null, 1, 'Standard'),
         (p_doc, 'review_by', -7, '{owner}', null, 1, 'Standard'),
         (p_doc, 'review_by', 7, '{owner}', 7, 8, 'Standard'),
         (p_doc, 'review_due', -3, '{pending}', null, 1, 'Standard'),
         (p_doc, 'review_due', -1, '{pending}', null, 1, 'Standard'),
         (p_doc, 'review_due', 0, '{pending}', null, 1, 'Standard')
$$;
revoke all on function public.lib_default_reminders(uuid) from public, anon, authenticated;

select public.lib_default_reminders(d.id) from public.lib_docs d
 where not exists (select 1 from public.lib_reminders r where r.doc_id = d.id);

-- Reminders due now (checked every 15 minutes). One row per person per reminder occurrence.
drop function if exists public.lib_reminders_due();
create or replace function public.lib_reminders_due()
returns table (doc_id uuid, reminder_id uuid, slip text, key text, anchor text, anchor_date date, offset_days int, message text, pending boolean)
language sql stable security definer set search_path = '' as $$
  with r as (
    select rm.*, d.status, d.visibility, d.owner_slip, d.created_by_slip doc_creator,
           case rm.anchor when 'review_by' then d.review_by when 'review_due' then d.review_due else rm.on_date end anchor_date
    from public.lib_reminders rm join public.lib_docs d on d.id = rm.doc_id
    where d.status <> 'archived'
      and (rm.anchor <> 'review_due' or d.status = 'in_review')
      and (rm.anchor <> 'review_by' or d.current_version > 0)
  ),
  occ as (
    select r.*, k, ((r.anchor_date + r.offset_days + k * coalesce(r.repeat_days, 0)) + r.send_time) at time zone 'America/New_York' fire_at
    from r, generate_series(0, case when r.repeat_days is null then 0 else r.repeat_max - 1 end) k
    where r.anchor_date is not null
  ),
  due as (
    select * from occ
    where fire_at <= now() and fire_at > now() - interval '2 days' and fire_at >= created_at - interval '15 minutes'
  ),
  who as (
    select due.*, x.slip as to_slip from due, lateral (
      select coalesce(due.owner_slip, due.doc_creator) slip where 'owner' = any (due.recipients)
      union select a.slip from public.lib_approvers a where a.doc_id = due.doc_id and 'approvers' = any (due.recipients)
      union select a.slip from public.lib_approvers a
             where a.doc_id = due.doc_id and a.decision is null and due.status = 'in_review' and 'pending' = any (due.recipients)
      union select m.slip from public.members m where m.active and m.is_board and 'board' = any (due.recipients)
      union select substr(t, 6) from unnest(due.recipients) t where t like 'slip:%'
    ) x
  )
  select w.doc_id, w.id, w.to_slip, w.anchor_date || ':' || w.k, w.anchor, w.anchor_date, w.offset_days, w.message,
         exists (select 1 from public.lib_approvers a where a.doc_id = w.doc_id and a.slip = w.to_slip and a.decision is null and w.status = 'in_review')
  from who w
  where w.to_slip is not null
    and public.lib_person_can_see(w.to_slip, w.visibility)
    and not exists (select 1 from public.lib_reminder_log l where l.reminder_id = w.id and l.slip = w.to_slip and l.key = w.anchor_date || ':' || w.k)
$$;
revoke all on function public.lib_reminders_due() from public, anon, authenticated;
grant execute on function public.lib_reminders_due() to service_role;

select cron.unschedule(jobid) from cron.job where jobname = 'library-reminders';
select cron.schedule('library-reminders', '*/15 * * * *', 'select public.lib_cron()');

/* ---------- 2. responses and marked-up copies ---------- */

create table if not exists public.lib_responses (
  id          uuid primary key default gen_random_uuid(),
  doc_id      uuid not null references public.lib_docs (id) on delete cascade,
  slip        text not null,
  name        text not null default '',
  version     int not null,
  decision    text not null check (decision in ('approved', 'changes', 'rejected')),
  comment     text check (length(comment) <= 4000),
  markup_path text unique,
  markup_name text,
  markup_mime text,
  markup_size bigint,
  at          timestamptz not null default now(),
  emailed_at  timestamptz
);
create index if not exists lib_responses_doc on public.lib_responses (doc_id, at desc);
alter table public.lib_responses enable row level security;
drop policy if exists lib_responses_read on public.lib_responses;
create policy lib_responses_read on public.lib_responses for select to authenticated using ((select public.lib_can_see(doc_id)));
revoke all on public.lib_responses from anon, authenticated;
grant select on public.lib_responses to authenticated;

alter table public.lib_docs add column if not exists review_started_by text;
alter table public.lib_docs add column if not exists approved_emailed_at timestamptz;
alter table public.lib_versions add column if not exists kept_approvals boolean not null default false;
alter table public.lib_versions add column if not exists change_emailed_at timestamptz;

drop function if exists public.lib_respond(uuid, text, text);
create or replace function public.lib_respond(p_doc uuid, p_decision text, p_comment text,
                                              p_markup_path text default null, p_markup_name text default null,
                                              p_markup_mime text default null, p_markup_size bigint default null)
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
  if p_markup_path is not null then
    if p_markup_path not like p_doc::text || '/markup/%' then raise exception 'That file is in the wrong place.'; end if;
    if not exists (select 1 from storage.objects o where o.bucket_id = 'library' and o.name = p_markup_path) then
      raise exception 'Your marked-up copy didn''t finish uploading. Please try again.';
    end if;
  end if;
  update public.lib_approvers set decision = p_decision, comment = c, decided_version = d.current_version, decided_at = now()
   where doc_id = p_doc and slip = me;
  insert into public.lib_responses (doc_id, slip, name, version, decision, comment, markup_path, markup_name, markup_mime, markup_size)
  values (p_doc, me, public.lib_name(me), d.current_version, p_decision, c, p_markup_path,
          case when p_markup_path is not null then left(coalesce(nullif(trim(p_markup_name), ''), 'marked-up copy'), 200) end,
          case when p_markup_path is not null then coalesce(p_markup_mime, '') end,
          case when p_markup_path is not null then coalesce(p_markup_size, 0) end);
  perform public.lib_log(p_doc, 'response_' || p_decision, coalesce(c, '') || case when p_markup_path is not null then ' (marked-up copy attached)' else '' end);
  return public.lib_check_approved(p_doc);
end $$;

/* ---------- 3. small fixes keep approvals ---------- */

-- Approvals count until the review is restarted (starting or restarting a review clears them).
create or replace function public.lib_check_approved(p_doc uuid)
returns boolean language plpgsql security definer set search_path = '' as $$
declare d public.lib_docs; total int; yes int; done boolean;
begin
  select * into d from public.lib_docs where id = p_doc;
  if d.status <> 'in_review' then return false; end if;
  select count(*), count(*) filter (where decision = 'approved') into total, yes from public.lib_approvers where doc_id = p_doc;
  done := total > 0 and case d.approval_rule when 'all' then yes = total when 'majority' then yes * 2 > total else yes >= 1 end;
  if done then
    update public.lib_docs set status = 'approved', approved_at = now(), approved_version = current_version where id = p_doc;
    insert into public.lib_history (doc_id, slip, name, action, detail)
    values (p_doc, null, null, 'approved', 'Version ' || d.current_version || ' approved (' || yes || ' of ' || total || ')');
  end if;
  return done;
end $$;
revoke all on function public.lib_check_approved(uuid) from public, anon, authenticated;

drop function if exists public.lib_add_version(uuid, text, text, text, bigint, text);
create or replace function public.lib_add_version(p_doc uuid, p_path text, p_name text, p_mime text, p_size bigint, p_note text,
                                                  p_keep_approvals boolean default false)
returns int language plpgsql security definer set search_path = '' as $$
declare d public.lib_docs := public.lib_doc_for_update(p_doc); v int; me text := public.lib_my_slip();
        keep boolean := coalesce(p_keep_approvals, false) and d.status in ('in_review', 'approved');
begin
  if split_part(p_path, '/', 1) <> p_doc::text or p_path like p_doc::text || '/markup/%' then raise exception 'That file is in the wrong place.'; end if;
  if not exists (select 1 from storage.objects o where o.bucket_id = 'library' and o.name = p_path) then
    raise exception 'The file didn''t finish uploading. Please try again.';
  end if;
  v := d.current_version + 1;
  insert into public.lib_versions (doc_id, version, storage_path, file_name, mime_type, size_bytes, note, uploaded_by_slip, uploaded_by_name, kept_approvals)
  values (p_doc, v, p_path, left(coalesce(nullif(trim(p_name), ''), 'document'), 200), coalesce(p_mime, ''), coalesce(p_size, 0),
          left(coalesce(trim(p_note), ''), 1000), me, public.lib_name(me), keep);
  update public.lib_docs set current_version = v,
         status = case when status = 'approved' and not keep then 'draft' else status end,
         approved_version = case when status = 'approved' and keep then v else approved_version end
   where id = p_doc;
  perform public.lib_log(p_doc, 'version', 'Version ' || v || case when keep then ' (small fix, approvals kept)' else '' end
                                           || coalesce(': ' || nullif(trim(p_note), ''), ''));
  if d.status = 'in_review' then
    if keep then
      perform public.lib_check_approved(p_doc);
    else
      update public.lib_approvers set decision = null, comment = null, decided_version = null, decided_at = null, notified_at = null
       where doc_id = p_doc;
      perform public.lib_log(p_doc, 'review_restarted', 'Big change, so everyone is asked to approve again');
    end if;
  end if;
  return v;
end $$;

create or replace function public.lib_start_review(p_doc uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare d public.lib_docs := public.lib_doc_for_update(p_doc);
begin
  if d.current_version = 0 then raise exception 'Upload the document first.'; end if;
  if d.status = 'archived' then raise exception 'Unarchive the document first.'; end if;
  if d.status = 'in_review' then raise exception 'This document is already under review.'; end if;
  if not exists (select 1 from public.lib_approvers where doc_id = p_doc) then raise exception 'Choose at least one approver.'; end if;
  update public.lib_approvers set decision = null, comment = null, decided_version = null, decided_at = null, notified_at = null where doc_id = p_doc;
  update public.lib_docs set status = 'in_review', review_started_by = public.lib_my_slip(), approved_emailed_at = null where id = p_doc;
  perform public.lib_log(p_doc, 'review_started', 'Version ' || d.current_version || coalesce(', due ' || to_char(d.review_due, 'FMMonth FMDD, YYYY'), ''));
end $$;

/* ---------- housekeeping ---------- */

-- New documents get the standard reminders; a document made board-only drops non-board people
-- from its reminders and approvers.
create or replace function public.lib_docs_after()
returns trigger language plpgsql security definer set search_path = '' as $$
declare n int;
begin
  if tg_op = 'INSERT' then
    perform public.lib_log(new.id, 'created', case new.visibility when 'board' then 'Board only' else 'Board and admins' end);
    perform public.lib_default_reminders(new.id);
    return null;
  end if;
  if new.visibility is distinct from old.visibility then
    perform public.lib_log(new.id, 'visibility', case new.visibility when 'board' then 'Now board only' else 'Now board and admins' end);
    if new.visibility = 'board' then
      delete from public.lib_approvers a where a.doc_id = new.id
        and not exists (select 1 from public.members m where m.slip = a.slip and m.is_board and m.active);
      get diagnostics n = row_count;
      if n > 0 then perform public.lib_log(new.id, 'approvers', n || ' non-board approver' || case when n = 1 then '' else 's' end || ' removed'); end if;
      delete from public.lib_reminders r where r.doc_id = new.id
        and not exists (select 1 from unnest(r.recipients) t where t not like 'slip:%' or public.lib_person_can_see(substr(t, 6), 'board'));
      update public.lib_reminders r set recipients = array(
          select t from unnest(r.recipients) t where t not like 'slip:%' or public.lib_person_can_see(substr(t, 6), 'board'))
       where r.doc_id = new.id;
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

revoke all on function public.lib_add_reminder(uuid, text, int, date, time, text[], int, int, text), public.lib_delete_reminder(uuid),
  public.lib_respond(uuid, text, text, text, text, text, bigint), public.lib_add_version(uuid, text, text, text, bigint, text, boolean),
  public.lib_start_review(uuid) from public, anon;
grant execute on function public.lib_add_reminder(uuid, text, int, date, time, text[], int, int, text), public.lib_delete_reminder(uuid),
  public.lib_respond(uuid, text, text, text, text, text, bigint), public.lib_add_version(uuid, text, text, text, bigint, text, boolean),
  public.lib_start_review(uuid) to authenticated;
