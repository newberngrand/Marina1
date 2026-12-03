-- Secretary's register for each slip (admins only):
--   certificate number; one line per co-owner with notice mailing address, email, phone,
--   date the address was filed and whether it came in writing; lender name and address;
--   whether the lender requested notice under §18.1 and when; date last updated and the Secretary's initials.
-- Every change keeps the earlier version in slip_registry_history and is written to the activity log.

create table if not exists public.slip_registry (
  slip               text primary key references public.members (slip) on update cascade,
  cert_number        text,
  owners             jsonb not null default '[]'::jsonb,   -- [{ name, address, email, phone, filed_on, in_writing }]
  lender_name        text,
  lender_address     text,
  lender_notice      boolean not null default false,       -- lender has requested notice under §18.1
  lender_notice_date date,
  updated_on         date not null default current_date,
  secretary_initials text,
  updated_at         timestamptz not null default now(),
  updated_by         text
);

create table if not exists public.slip_registry_history (
  id          bigint generated always as identity primary key,
  slip        text not null,
  saved_at    timestamptz not null default now(),
  saved_by    text,
  change      text not null,          -- 'updated' or 'deleted'
  old_row     jsonb not null           -- the register entry as it was before this change
);
create index if not exists slip_registry_history_slip on public.slip_registry_history (slip, saved_at desc);

alter table public.slip_registry enable row level security;
alter table public.slip_registry_history enable row level security;
create policy registry_admin on public.slip_registry for all to authenticated
  using ((select public.is_admin())) with check ((select public.is_admin()));
create policy registry_history_admin_read on public.slip_registry_history for select to authenticated
  using ((select public.is_admin()));

create or replace function public.slip_registry_track()
returns trigger language plpgsql security definer set search_path = ''
as $$
declare who text; r public.slip_registry;
begin
  select m.slip into who from public.members m where m.user_id = auth.uid();
  if tg_op = 'DELETE' then r := old; else r := new; end if;
  if tg_op in ('UPDATE', 'DELETE') then
    insert into public.slip_registry_history (slip, saved_by, change, old_row)
    values (old.slip, who, case tg_op when 'DELETE' then 'deleted' else 'updated' end, to_jsonb(old));
  end if;
  insert into public.activity_log (user_id, slip, is_member, action, target_type, target_id, target_label, details)
  values (auth.uid(), who, who is not null,
          case tg_op when 'INSERT' then 'registry_created' when 'UPDATE' then 'registry_updated' else 'registry_deleted' end,
          'member', r.slip, r.slip, jsonb_build_object('initials', r.secretary_initials));
  return null;
end
$$;

create trigger slip_registry_track after insert or update or delete on public.slip_registry
  for each row execute function public.slip_registry_track();

-- Stamp who saved it (the date and initials come from the form).
create or replace function public.slip_registry_stamp()
returns trigger language plpgsql security definer set search_path = ''
as $$
begin
  new.updated_at := now();
  select m.slip into new.updated_by from public.members m where m.user_id = auth.uid();
  return new;
end
$$;
create trigger slip_registry_stamp before insert or update on public.slip_registry
  for each row execute function public.slip_registry_stamp();
