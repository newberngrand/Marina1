-- 5 Card Poker Run: "you missed a day" reminder emails.
-- When an admin ticks "Email a reminder to players who miss a day" on a game, then on each game day
-- (day 2 onward) at the chosen time, every player who missed the day before, is still in the game
-- and hasn't picked yet today gets one email: pick two slips today, or miss again and you're out.
-- pg_cron checks every 15 minutes; the "game-remind" edge function sends the emails.
-- Practice games and practice players never get emails.

alter table public.events
  add column if not exists game_remind      boolean not null default false,
  add column if not exists game_remind_time time    not null default '09:00';

-- One row per player per game day they were reminded, so nobody gets the same reminder twice.
create table if not exists public.game_reminders_sent (
  entry_id uuid not null references public.game_entries (id) on delete cascade,
  day      integer not null,
  sent_at  timestamptz not null default now(),
  primary key (entry_id, day)
);
alter table public.game_reminders_sent enable row level security;
revoke all on public.game_reminders_sent from anon, authenticated;

-- Players to remind right now.
create or replace function public.game_reminders_due()
returns table (entry_id uuid, event_id uuid, title text, prize text, name text, email text,
               day integer, picks_left integer, last_day boolean, ends_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select en.id, e.id, e.title, e.game_prize, en.name, lower(trim(en.email)), ck.cur, st.picks_left, ck.cur = 5, e.ends_at
  from public.events e
  cross join lateral public.game_clock(e.id) ck
  join public.game_entries en on en.event_id = e.id
  cross join lateral public.game_entry_status(en.id) st
  where e.event_type = 'game' and e.game_kind = 'poker_run' and e.active
    and e.game_remind and not e.game_practice
    and ck.cur is not null and ck.cur >= 2
    and (now() at time zone 'America/New_York')::time >= e.game_remind_time
    and not en.is_bot and en.finished_at is null
    and coalesce(en.email, '') ~ '^[^@\s<>]+@[^@\s<>]+\.[^@\s<>]+$'
    and en.joined_day <= ck.cur - 1
    and st.phase = 'pick'
    and not exists (select 1 from public.game_cards c
                    where c.entry_id = en.id and c.day = ck.cur - 1 and c.kind = 'pick')
    and not exists (select 1 from public.game_reminders_sent s where s.entry_id = en.id and s.day = ck.cur)
$$;
revoke all on function public.game_reminders_due() from public, anon, authenticated;
grant execute on function public.game_reminders_due() to service_role;

create or replace function public.game_remind_cron()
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
revoke all on function public.game_remind_cron() from public, anon, authenticated;

select cron.unschedule(jobid) from cron.job where jobname = 'game-reminders';
select cron.schedule('game-reminders', '*/15 * * * *', 'select public.game_remind_cron()');
