-- 074: admins choose whether an event shows on the Member Portal calendar.
-- Everything stays on the calendar except Harbor Hunt, which is played any time.
alter table public.events
  add column if not exists show_on_calendar boolean not null default true;

update public.events set show_on_calendar = false
  where event_type = 'game' and game_kind = 'harbor_hunt';
