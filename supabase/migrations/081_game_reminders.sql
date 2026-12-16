-- 081: Poker Run reminders.
-- A Poker Run can email players who haven't played yet today, at a set time (Eastern):
--   game_remind      off | missed (missed yesterday and haven't picked today: they're out if they
--                    miss today too) | all (anyone who still has a pick to make today)
--   game_remind_time when the day's reminder goes out (checked every 15 minutes)
-- Admins can also send one right away from the Events list (game-remind edge function, action "send").
-- Each player gets at most one automatic reminder a day (game_reminder_log); practice games never send.

alter table public.events
  add column if not exists game_remind      text not null default 'off' check (game_remind in ('off', 'missed', 'all')),
  add column if not exists game_remind_time time not null default '10:00';

create table if not exists public.game_reminder_log (
  entry_id uuid not null references public.game_entries (id) on delete cascade,
  day      integer not null,
  manual   boolean not null default false,
  sent_at  timestamptz not null default now(),
  primary key (entry_id, day)
);
alter table public.game_reminder_log enable row level security;
revoke all on public.game_reminder_log from anon, authenticated;

-- Players to remind today. p_who: missed | all
create or replace function public.game_reminder_targets(p_event uuid, p_who text)
returns table (entry_id uuid, name text, email text, missed boolean, picks_left integer, day integer, reminded boolean)
language plpgsql stable security definer set search_path = '' as $$
declare e public.events; ck record;
begin
  select * into e from public.events where id = p_event and event_type = 'game' and game_kind = 'poker_run';
  if not found or e.game_practice then return; end if;
  select * into ck from public.game_clock(p_event);
  if ck.cur is null then return; end if;
  return query
  select g.id, g.name, g.email, x.missed, st.picks_left, ck.cur,
         exists (select 1 from public.game_reminder_log l where l.entry_id = g.id and l.day = ck.cur)
    from public.game_entries g
    cross join lateral public.game_entry_status(g.id) st
    cross join lateral (select ck.cur > 1 and ck.cur - 1 >= g.joined_day
      and not exists (select 1 from public.game_cards c where c.entry_id = g.id and c.kind = 'pick' and c.day = ck.cur - 1)
      and not exists (select 1 from public.game_cards c where c.entry_id = g.id and c.kind = 'pick' and c.day = ck.cur) as missed) x
   where g.event_id = p_event and not g.is_bot and st.phase = 'pick'
     and (p_who = 'all' or (p_who = 'missed' and x.missed))
   order by g.name;
end $$;
revoke all on function public.game_reminder_targets(uuid, text) from public, anon, authenticated;
grant execute on function public.game_reminder_targets(uuid, text) to service_role;

-- For the admin "Send reminders" box: who would get one right now.
create or replace function public.game_reminder_preview(p_event uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.is_admin() then raise exception 'Admins only.'; end if;
  return jsonb_build_object(
    'day', (select cur from public.game_clock(p_event)),
    'players', coalesce((select jsonb_agg(jsonb_build_object('name', t.name, 'missed', t.missed, 'picks_left', t.picks_left,
                 'has_email', coalesce(t.email, '') ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$', 'reminded', t.reminded))
               from public.game_reminder_targets(p_event, 'all') t), '[]'::jsonb));
end $$;
revoke all on function public.game_reminder_preview(uuid) from public, anon;
grant execute on function public.game_reminder_preview(uuid) to authenticated;

-- Automatic reminders due now: active, real (not practice) Poker Runs with reminders on, on a game
-- day, once the reminder time has passed, to players not already reminded today.
create or replace function public.game_reminders_due()
returns table (event_id uuid, entry_id uuid)
language sql stable security definer set search_path = '' as $$
  select e.id, t.entry_id
    from public.events e
    cross join lateral public.game_reminder_targets(e.id, e.game_remind) t
   where e.event_type = 'game' and e.game_kind = 'poker_run' and e.active and not e.game_practice
     and e.game_remind <> 'off'
     and (now() at time zone 'America/New_York')::time >= e.game_remind_time
     and now() < e.ends_at
     and not t.reminded
$$;
revoke all on function public.game_reminders_due() from public, anon, authenticated;
grant execute on function public.game_reminders_due() to service_role;

create or replace function public.game_cron()
returns void language plpgsql security definer set search_path = '' as $$
declare tok text;
begin
  if not exists (select 1 from public.game_reminders_due()) then return; end if;
  select cron_token into tok from public.review_secrets where id = 1;
  perform net.http_post(
    url := 'https://afejychfqezorwyqfcsh.supabase.co/functions/v1/game-remind',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-cron-token', tok),
    body := '{"action":"remind"}'::jsonb,
    timeout_milliseconds := 10000);
end $$;
revoke all on function public.game_cron() from public, anon, authenticated;

select cron.unschedule(jobid) from cron.job where jobname = 'game-reminders';
select cron.schedule('game-reminders', '*/15 * * * *', 'select public.game_cron()');
