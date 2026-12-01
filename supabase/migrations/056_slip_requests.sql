-- Slip requests from the public Request a Slip page (request-slip.html). Anyone can send one;
-- each is kept here and emailed by the slip-request-email function to the address set on the
-- Admin page, Settings tab (site_settings.slip_request_email). When that is blank the email goes
-- to the Help Requests default address (site_settings.help_notify_email).

create table if not exists public.slip_requests (
  id           uuid primary key default gen_random_uuid(),
  created_at   timestamptz not null default now(),
  last_name    text not null,
  first_name   text not null,
  plans        text not null default '',
  vessel_name  text not null default '',
  length       text not null default '',
  beam         text not null default '',
  draft        text not null default '',
  email        text not null,
  phone        text not null default '',
  arrival      date,
  departure    date,
  notified_at  timestamptz
);
create index if not exists slip_requests_recent on public.slip_requests (created_at desc);
alter table public.slip_requests enable row level security;
drop policy if exists slip_requests_admin_read on public.slip_requests;
create policy slip_requests_admin_read on public.slip_requests for select to authenticated
  using ((select public.is_admin()));
revoke all on public.slip_requests from anon, authenticated;
grant select on public.slip_requests to authenticated;

create or replace function public.slip_request_submit(p_last text, p_first text, p_plans text, p_vessel text,
  p_length text, p_beam text, p_draft text, p_email text, p_phone text, p_arrival date, p_departure date)
returns uuid language plpgsql security definer set search_path = ''
as $$
declare id uuid; em text := lower(trim(coalesce(p_email, ''))); ph text := trim(coalesce(p_phone, ''));
begin
  if nullif(trim(coalesce(p_last, '')), '') is null or nullif(trim(coalesce(p_first, '')), '') is null then
    raise exception 'Please enter your first and last name.' using errcode = 'P0001';
  end if;
  if em !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then raise exception 'Please enter a valid email address.' using errcode = 'P0001'; end if;
  if length(regexp_replace(ph, '\D', '', 'g')) < 10 then
    raise exception 'Please enter a phone number with area code.' using errcode = 'P0001';
  end if;
  if nullif(trim(coalesce(p_length, '')), '') is null then raise exception 'Please enter your boat''s length.' using errcode = 'P0001'; end if;
  if p_arrival is null then raise exception 'Please choose an estimated arrival date.' using errcode = 'P0001'; end if;
  if p_arrival < (now() at time zone 'America/New_York')::date - 1 then
    raise exception 'The arrival date is in the past.' using errcode = 'P0001';
  end if;
  if p_departure is not null and p_departure < p_arrival then
    raise exception 'The departure date is before the arrival date.' using errcode = 'P0001';
  end if;
  -- Keep a runaway script from flooding the office inbox.
  if (select count(*) from public.slip_requests s where s.email = em and s.created_at > now() - interval '1 day') >= 5
     or (select count(*) from public.slip_requests s where s.created_at > now() - interval '1 hour') >= 30 then
    raise exception 'We have received a lot of requests. Please call the marina office at (252) 638-0318.' using errcode = 'P0001';
  end if;
  insert into public.slip_requests (last_name, first_name, plans, vessel_name, length, beam, draft, email, phone, arrival, departure)
  values (left(trim(p_last), 80), left(trim(p_first), 80), left(trim(coalesce(p_plans, '')), 4000), left(trim(coalesce(p_vessel, '')), 120),
          left(trim(p_length), 30), left(trim(coalesce(p_beam, '')), 30), left(trim(coalesce(p_draft, '')), 30),
          left(em, 254), left(ph, 40), p_arrival, p_departure)
  returning slip_requests.id into id;
  return id;
end
$$;
revoke execute on function public.slip_request_submit(text, text, text, text, text, text, text, text, text, date, date) from public;
grant execute on function public.slip_request_submit(text, text, text, text, text, text, text, text, text, date, date) to anon, authenticated;

-- Email the office about each new request (slip-request-email function; it sends at most once per request).
create or replace function public.notify_slip_request_email()
returns trigger language plpgsql security definer set search_path = ''
as $$
begin
  perform net.http_post(
    url := 'https://afejychfqezorwyqfcsh.supabase.co/functions/v1/slip-request-email',
    body := jsonb_build_object('id', new.id),
    headers := jsonb_build_object('Content-Type', 'application/json', 'apikey', 'sb_publishable_feYqbTeGauYt9xQaQk0mtw_7ZZsFbmM'));
  return null;
exception when others then
  return null;
end
$$;
drop trigger if exists slip_requests_email on public.slip_requests;
create trigger slip_requests_email after insert on public.slip_requests for each row execute function public.notify_slip_request_email();
