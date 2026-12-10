-- Board page menu: Documents, Minutes, Agents.
--
-- 1. Board document reviews. A board member uploads a document, picks which board members must
--    review it and by when, and sets reminder emails ("3 days before", "4 hours before"). This
--    reuses doc_reviews / doc_reviewers (034): rows with board = true belong to the board and are
--    managed on the Board page; the admin page's "For Review" rows stay as they were.
--    pg_cron checks every 15 minutes and asks the "review" edge function to send due reminders,
--    only to reviewers who have not responded.
-- 2. Agents. Claude scheduled tasks (such as the slip owner mail check) read their settings from
--    these tables at the start of each run: on/off, which Eastern-time hours to run, and who gets
--    the alert (To / CC / BCC). The Board page edits them; each run writes a line to agent_runs.

/* ---------- 1. Board document reviews ---------- */

alter table public.doc_reviews add column if not exists board boolean not null default false;
alter table public.doc_reviews add column if not exists due_time time not null default '17:00';
-- [{"n": 3, "unit": "days"}, {"n": 4, "unit": "hours"}] : times before the due date/time (Eastern).
alter table public.doc_reviews add column if not exists reminders jsonb not null default '[]'::jsonb;
alter table public.doc_reviews add column if not exists created_by_slip text;
alter table public.doc_reviews add column if not exists updated_at timestamptz not null default now();
alter table public.doc_reviews drop constraint if exists doc_reviews_reminders_ok;
alter table public.doc_reviews add constraint doc_reviews_reminders_ok check (jsonb_typeof(reminders) = 'array' and jsonb_array_length(reminders) <= 10);

-- The service-role twin of my_board_slip(), for edge functions that only know the caller's uid.
create or replace function public.board_slip_by_uid(p_uid uuid)
returns text language sql stable security definer set search_path = ''
as $$
  select m.slip
  from public.members me
  join public.members m on m.active and m.is_board
       and (m.slip = me.slip or (me.member_class = 'certificated' and nullif(trim(me.email), '') is not null
                                 and lower(trim(m.email)) = lower(trim(me.email))))
  where me.user_id = p_uid and me.active
  order by (m.slip = me.slip) desc, m.slip
  limit 1
$$;
revoke execute on function public.board_slip_by_uid(uuid) from public, anon, authenticated;
grant execute on function public.board_slip_by_uid(uuid) to service_role;

-- Admins keep full access to every review. Board members see and manage the board's reviews;
-- only the person who added one (or an admin) can delete it.
drop policy if exists doc_reviews_admin on public.doc_reviews;
create policy doc_reviews_admin on public.doc_reviews for all to authenticated
  using ((select public.is_admin())) with check ((select public.is_admin()));
drop policy if exists doc_reviews_board_read on public.doc_reviews;
create policy doc_reviews_board_read on public.doc_reviews for select to authenticated
  using (board and (select public.is_board()));
drop policy if exists doc_reviews_board_insert on public.doc_reviews;
create policy doc_reviews_board_insert on public.doc_reviews for insert to authenticated
  with check (board and (select public.is_board()) and created_by_slip = (select public.my_board_slip()));
drop policy if exists doc_reviews_board_update on public.doc_reviews;
create policy doc_reviews_board_update on public.doc_reviews for update to authenticated
  using (board and (select public.is_board())) with check (board and (select public.is_board()));
drop policy if exists doc_reviews_board_delete on public.doc_reviews;
create policy doc_reviews_board_delete on public.doc_reviews for delete to authenticated
  using (board and created_by_slip = (select public.my_board_slip()));

drop policy if exists doc_reviewers_board_read on public.doc_reviewers;
create policy doc_reviewers_board_read on public.doc_reviewers for select to authenticated
  using ((select public.is_board()) and exists (select 1 from public.doc_reviews r where r.id = review_id and r.board));

-- Files for board reviews live under board-reviews/ in marina-docs.
drop policy if exists board_reviews_files_read on storage.objects;
create policy board_reviews_files_read on storage.objects for select to authenticated
  using (bucket_id = 'marina-docs' and (storage.foldername(name))[1] = 'board-reviews' and (select public.is_board()));
drop policy if exists board_reviews_files_insert on storage.objects;
create policy board_reviews_files_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'marina-docs' and (storage.foldername(name))[1] = 'board-reviews' and (select public.is_board()));
drop policy if exists board_reviews_files_delete on storage.objects;
create policy board_reviews_files_delete on storage.objects for delete to authenticated
  using (bucket_id = 'marina-docs' and (storage.foldername(name))[1] = 'board-reviews' and (select public.is_board()));

-- A board member responds on the Board page (the emailed link works too).
create or replace function public.board_review_respond(p_review_id uuid, p_decision text, p_comment text)
returns timestamptz language plpgsql security definer set search_path = '' as $$
declare me text := public.my_board_slip(); r public.doc_reviewers; rv public.doc_reviews; t timestamptz := now();
begin
  if me is null then raise exception 'Only board members can respond here.'; end if;
  select * into rv from public.doc_reviews where id = p_review_id and board;
  if rv.id is null then raise exception 'That document is no longer under review.'; end if;
  if rv.status <> 'open' then raise exception 'This review has been closed, so responses can''t be changed.'; end if;
  select * into r from public.doc_reviewers where review_id = p_review_id and slip = me;
  if r.id is null then raise exception 'You are not on the reviewer list for this document.'; end if;
  if p_decision not in ('approved', 'changes', 'comment') then raise exception 'Please choose a response.'; end if;
  p_comment := nullif(trim(coalesce(p_comment, '')), '');
  if p_decision <> 'approved' and p_comment is null then raise exception 'Please add a comment saying what should change.'; end if;
  if length(p_comment) > 4000 then raise exception 'Please keep comments under 4,000 characters.'; end if;
  update public.doc_reviewers set decision = p_decision, comment = p_comment, responded_at = t, viewed_at = coalesce(viewed_at, t)
   where id = r.id;
  return t;
end $$;

create or replace function public.board_review_viewed(p_review_id uuid)
returns void language sql security definer set search_path = '' as $$
  update public.doc_reviewers set viewed_at = now()
   where review_id = p_review_id and slip = public.my_board_slip() and viewed_at is null
     and exists (select 1 from public.doc_reviews r where r.id = p_review_id and r.board)
$$;
revoke execute on function public.board_review_respond(uuid, text, text), public.board_review_viewed(uuid) from public, anon;
grant execute on function public.board_review_respond(uuid, text, text), public.board_review_viewed(uuid) to authenticated;

-- Reminders already sent, so each one goes out once per reviewer.
create table if not exists public.doc_review_reminders_sent (
  reviewer_id  uuid not null references public.doc_reviewers (id) on delete cascade,
  reminder_key text not null,
  sent_at      timestamptz not null default now(),
  primary key (reviewer_id, reminder_key)
);
alter table public.doc_review_reminders_sent enable row level security;
revoke all on public.doc_review_reminders_sent from anon, authenticated;

-- Reminders that are due now: open board reviews with a due date, reviewers who have not
-- responded, the reminder time has arrived (and came after they were invited), and the due time
-- is not more than an hour gone.
create or replace function public.doc_review_reminders_due()
returns table (review_id uuid, reviewer_id uuid, reminder_key text, label text)
language sql stable security definer set search_path = '' as $$
  with rem as (
    select rv.id review_id, (x->>'n')::int n, x->>'unit' unit,
           ((rv.due_date + rv.due_time) at time zone 'America/New_York') due
    from public.doc_reviews rv, jsonb_array_elements(rv.reminders) x
    where rv.board and rv.status = 'open' and rv.due_date is not null
      and x->>'unit' in ('days', 'hours') and (x->>'n') ~ '^\d{1,3}$'
  )
  select rem.review_id, d.id, rem.n || ' ' || rem.unit,
         case when rem.n = 0 then 'now due'
              else rem.n || ' ' || case when rem.n = 1 then rtrim(rem.unit, 's') else rem.unit end || ' left' end
  from rem
  join public.doc_reviewers d on d.review_id = rem.review_id and d.decision is null and d.email_status = 'sent'
  where rem.due - case rem.unit when 'days' then make_interval(days => rem.n) else make_interval(hours => rem.n) end <= now()
    and rem.due - case rem.unit when 'days' then make_interval(days => rem.n) else make_interval(hours => rem.n) end > coalesce(d.invited_at, now())
    and now() < rem.due + interval '1 hour'
    and not exists (select 1 from public.doc_review_reminders_sent s where s.reviewer_id = d.id and s.reminder_key = rem.n || ' ' || rem.unit)
$$;
revoke all on function public.doc_review_reminders_due() from public, anon, authenticated;
grant execute on function public.doc_review_reminders_due() to service_role;

-- The key pg_cron uses to call the review function. Only the service role can read it.
create table if not exists public.review_secrets (
  id         int primary key default 1 check (id = 1),
  cron_token text not null default encode(extensions.gen_random_bytes(24), 'hex')
);
insert into public.review_secrets (id) values (1) on conflict do nothing;
alter table public.review_secrets enable row level security;
revoke all on public.review_secrets from anon, authenticated;

create or replace function public.doc_review_cron()
returns void language plpgsql security definer set search_path = '' as $$
declare tok text;
begin
  if not exists (select 1 from public.doc_review_reminders_due()) then return; end if;
  select cron_token into tok from public.review_secrets where id = 1;
  perform net.http_post(
    url := 'https://afejychfqezorwyqfcsh.supabase.co/functions/v1/review',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-cron-token', tok),
    body := '{"action":"remind"}'::jsonb,
    timeout_milliseconds := 10000);
end $$;
revoke all on function public.doc_review_cron() from public, anon, authenticated;

select cron.unschedule(jobid) from cron.job where jobname = 'doc-review-reminders';
select cron.schedule('doc-review-reminders', '*/15 * * * *', 'select public.doc_review_cron()');

/* ---------- 2. Agents ---------- */

create table if not exists public.agents (
  id          text primary key check (id ~ '^[a-z0-9-]{2,60}$'),
  name        text not null check (length(trim(name)) between 1 and 120),
  description text not null default '' check (length(description) <= 2000),
  enabled     boolean not null default true,
  -- Eastern-time hours to run (the scheduled task wakes at :01 every hour, 7 AM to 8 PM).
  run_hours   int[] not null default '{}' check (run_hours <@ array[7,8,9,10,11,12,13,14,15,16,17,18,19,20]),
  run_days    int[] not null default '{0,1,2,3,4,5,6}' check (run_days <@ array[0,1,2,3,4,5,6]),  -- 0 = Sunday
  updated_at  timestamptz not null default now(),
  updated_by  text
);
alter table public.agents enable row level security;
drop policy if exists agents_read on public.agents;
create policy agents_read on public.agents for select to authenticated
  using ((select public.is_board()) or (select public.is_admin()));
drop policy if exists agents_update on public.agents;
create policy agents_update on public.agents for update to authenticated
  using ((select public.is_board()) or (select public.is_admin()))
  with check ((select public.is_board()) or (select public.is_admin()));
revoke all on public.agents from anon, authenticated;
grant select on public.agents to authenticated;
grant update (enabled, run_hours, run_days, description, updated_at, updated_by) on public.agents to authenticated;

create table if not exists public.agent_recipients (
  id       uuid primary key default gen_random_uuid(),
  agent_id text not null references public.agents (id) on delete cascade,
  email    text not null check (email ~ '^[^@\s<>]+@[^@\s<>]+\.[^@\s<>]+$' and length(email) <= 200),
  name     text not null default '' check (length(name) <= 120),
  kind     text not null default 'to' check (kind in ('to', 'cc', 'bcc')),
  created_at timestamptz not null default now()
);
create unique index if not exists agent_recipients_unique on public.agent_recipients (agent_id, lower(email));
alter table public.agent_recipients enable row level security;
drop policy if exists agent_recipients_all on public.agent_recipients;
create policy agent_recipients_all on public.agent_recipients for all to authenticated
  using ((select public.is_board()) or (select public.is_admin()))
  with check ((select public.is_board()) or (select public.is_admin()));
revoke all on public.agent_recipients from anon;
grant select, insert, update, delete on public.agent_recipients to authenticated;

create table if not exists public.agent_runs (
  id       uuid primary key default gen_random_uuid(),
  agent_id text not null references public.agents (id) on delete cascade,
  ran_at   timestamptz not null default now(),
  matched  int not null default 0,
  sent     boolean not null default false,
  note     text check (length(note) <= 2000)
);
create index if not exists agent_runs_recent on public.agent_runs (agent_id, ran_at desc);
alter table public.agent_runs enable row level security;
drop policy if exists agent_runs_read on public.agent_runs;
create policy agent_runs_read on public.agent_runs for select to authenticated
  using ((select public.is_board()) or (select public.is_admin()));
revoke all on public.agent_runs from anon, authenticated;
grant select on public.agent_runs to authenticated;

insert into public.agents (id, name, description, enabled, run_hours)
values ('slip-owner-mail', 'Slip owner mail alert',
        'Checks the bod@newberngrand.com mailbox for new mail from certificated slip owners and sends one alert email listing each message with a short summary.',
        true, '{10,13,16}')
on conflict (id) do nothing;
insert into public.agent_recipients (agent_id, email, name, kind) values
  ('slip-owner-mail', 'bod@newberngrand.com', 'Board of Directors', 'to'),
  ('slip-owner-mail', 'goofyfoot2010@gmail.com', '', 'bcc')
on conflict do nothing;
