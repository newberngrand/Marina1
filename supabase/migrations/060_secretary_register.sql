-- Secretary's register (Bylaws §6.7, Art. 10 §2.2, Art. 12(e); Declaration §18.1).
-- One register record per Membership (slip), plus one line per co-owner with their notice address.
-- Slip number, owner of record, class and status stay in public.members; nothing is copied here.
-- Admins only: the register holds mailing addresses and lender details.

create table if not exists public.register_memberships (
  slip                    text primary key references public.members (slip) on update cascade on delete cascade,
  certificate_no          text check (certificate_no is null or length(certificate_no) <= 40),
  lender_name             text check (lender_name is null or length(lender_name) <= 200),
  lender_address1         text check (lender_address1 is null or length(lender_address1) <= 200),
  lender_address2         text check (lender_address2 is null or length(lender_address2) <= 200),
  lender_city             text check (lender_city is null or length(lender_city) <= 100),
  lender_state            text check (lender_state is null or length(lender_state) <= 40),
  lender_zip              text check (lender_zip is null or length(lender_zip) <= 20),
  lender_notice_requested boolean not null default false,
  lender_notice_date      date,
  notes                   text check (notes is null or length(notes) <= 2000),
  secretary_initials      text check (secretary_initials is null or length(secretary_initials) <= 10),
  updated_at              timestamptz not null default now(),
  updated_by              uuid default auth.uid()
);

create table if not exists public.register_owners (
  id               uuid primary key default gen_random_uuid(),
  slip             text not null references public.members (slip) on update cascade on delete cascade,
  sort             integer not null default 0,
  full_name        text not null check (length(full_name) between 1 and 200),
  address1         text check (address1 is null or length(address1) <= 200),
  address2         text check (address2 is null or length(address2) <= 200),
  city             text check (city is null or length(city) <= 100),
  state            text check (state is null or length(state) <= 40),
  zip              text check (zip is null or length(zip) <= 20),
  email            text check (email is null or length(email) <= 254),
  phone            text check (phone is null or length(phone) <= 40),
  address_filed_on date,
  filed_in_writing boolean not null default false,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);
create index if not exists register_owners_slip_idx on public.register_owners (slip, sort);

alter table public.register_memberships enable row level security;
alter table public.register_owners enable row level security;
drop policy if exists register_memberships_admin on public.register_memberships;
create policy register_memberships_admin on public.register_memberships for all to authenticated
  using ((select public.is_admin())) with check ((select public.is_admin()));
drop policy if exists register_owners_admin on public.register_owners;
create policy register_owners_admin on public.register_owners for all to authenticated
  using ((select public.is_admin())) with check ((select public.is_admin()));
revoke all on public.register_memberships, public.register_owners from anon;
grant select, insert, update, delete on public.register_memberships, public.register_owners to authenticated;

-- Save one slip's register record and its co-owner lines together (all or nothing).
-- p_rec: the register_memberships fields. p_owners: an array of co-owner lines in display order;
-- lines left out are removed. Runs as the caller, so the admin-only policies above still apply.
create or replace function public.register_save(p_slip text, p_rec jsonb, p_owners jsonb)
returns timestamptz language plpgsql security invoker set search_path = ''
as $$
declare o jsonb; i integer := 0; ids uuid[] := '{}'; oid uuid; stamp timestamptz := now();
begin
  if not coalesce(public.is_admin(), false) then raise exception 'Only admins can change the register.' using errcode = 'P0001'; end if;
  if not exists (select 1 from public.members where slip = p_slip) then raise exception 'Slip % was not found.', p_slip using errcode = 'P0001'; end if;
  if coalesce(trim(p_rec->>'secretary_initials'), '') = '' then raise exception 'Please enter the Secretary''s initials.' using errcode = 'P0001'; end if;
  if jsonb_typeof(p_owners) <> 'array' or jsonb_array_length(p_owners) = 0 then raise exception 'The register needs at least one member name.' using errcode = 'P0001'; end if;

  insert into public.register_memberships as r (slip, certificate_no, lender_name, lender_address1, lender_address2, lender_city, lender_state, lender_zip,
      lender_notice_requested, lender_notice_date, notes, secretary_initials, updated_at, updated_by)
  values (p_slip, nullif(trim(p_rec->>'certificate_no'), ''), nullif(trim(p_rec->>'lender_name'), ''),
      nullif(trim(p_rec->>'lender_address1'), ''), nullif(trim(p_rec->>'lender_address2'), ''), nullif(trim(p_rec->>'lender_city'), ''),
      nullif(trim(p_rec->>'lender_state'), ''), nullif(trim(p_rec->>'lender_zip'), ''),
      coalesce((p_rec->>'lender_notice_requested')::boolean, false), nullif(p_rec->>'lender_notice_date', '')::date,
      nullif(trim(p_rec->>'notes'), ''), upper(trim(p_rec->>'secretary_initials')), stamp, auth.uid())
  on conflict (slip) do update set certificate_no = excluded.certificate_no, lender_name = excluded.lender_name,
      lender_address1 = excluded.lender_address1, lender_address2 = excluded.lender_address2, lender_city = excluded.lender_city,
      lender_state = excluded.lender_state, lender_zip = excluded.lender_zip, lender_notice_requested = excluded.lender_notice_requested,
      lender_notice_date = excluded.lender_notice_date, notes = excluded.notes, secretary_initials = excluded.secretary_initials,
      updated_at = excluded.updated_at, updated_by = excluded.updated_by;

  for o in select * from jsonb_array_elements(p_owners) loop
    i := i + 1;
    if coalesce(trim(o->>'full_name'), '') = '' then raise exception 'Co-owner line % needs a name.', i using errcode = 'P0001'; end if;
    oid := nullif(o->>'id', '')::uuid;
    if oid is not null and exists (select 1 from public.register_owners where id = oid and slip = p_slip) then
      update public.register_owners set sort = i, full_name = trim(o->>'full_name'),
        address1 = nullif(trim(o->>'address1'), ''), address2 = nullif(trim(o->>'address2'), ''), city = nullif(trim(o->>'city'), ''),
        state = nullif(trim(o->>'state'), ''), zip = nullif(trim(o->>'zip'), ''), email = nullif(trim(o->>'email'), ''),
        phone = nullif(trim(o->>'phone'), ''), address_filed_on = nullif(o->>'address_filed_on', '')::date,
        filed_in_writing = coalesce((o->>'filed_in_writing')::boolean, false), updated_at = stamp
      where id = oid;
    else
      insert into public.register_owners (slip, sort, full_name, address1, address2, city, state, zip, email, phone, address_filed_on, filed_in_writing)
      values (p_slip, i, trim(o->>'full_name'), nullif(trim(o->>'address1'), ''), nullif(trim(o->>'address2'), ''), nullif(trim(o->>'city'), ''),
        nullif(trim(o->>'state'), ''), nullif(trim(o->>'zip'), ''), nullif(trim(o->>'email'), ''), nullif(trim(o->>'phone'), ''),
        nullif(o->>'address_filed_on', '')::date, coalesce((o->>'filed_in_writing')::boolean, false))
      returning id into oid;
    end if;
    ids := ids || oid;
  end loop;
  delete from public.register_owners where slip = p_slip and not (id = any (ids));
  return stamp;
end
$$;
revoke execute on function public.register_save(text, jsonb, jsonb) from anon, public;
grant execute on function public.register_save(text, jsonb, jsonb) to authenticated;
