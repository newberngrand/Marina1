-- Documents and photos kept with a slip's registry entry (insurance, correspondence, etc.). Admins only.
-- Files live in marina-docs under slip-files/<slip>/. Additions and deletions go to the activity log.

create table if not exists public.slip_files (
  id           uuid primary key default gen_random_uuid(),
  slip         text not null references public.members (slip) on update cascade,
  kind         text not null check (kind in ('photo', 'document')),
  storage_path text not null,
  thumb_path   text,
  file_name    text not null,
  size_bytes   bigint,
  note         text,
  uploaded_at  timestamptz not null default now(),
  uploaded_by  text
);
create index if not exists slip_files_slip on public.slip_files (slip, uploaded_at desc);

alter table public.slip_files enable row level security;
create policy slip_files_admin on public.slip_files for all to authenticated
  using ((select public.is_admin())) with check ((select public.is_admin()));

create or replace function public.slip_files_track()
returns trigger language plpgsql security definer set search_path = ''
as $$
declare who text; r public.slip_files;
begin
  select m.slip into who from public.members m where m.user_id = auth.uid();
  if tg_op = 'DELETE' then r := old; else r := new; end if;
  if tg_op = 'UPDATE' and old.note is not distinct from new.note then return null; end if;
  insert into public.activity_log (user_id, slip, is_member, action, target_type, target_id, target_label, details)
  values (auth.uid(), who, who is not null,
          case tg_op when 'INSERT' then 'slip_file_added' when 'UPDATE' then 'slip_file_updated' else 'slip_file_deleted' end,
          'member', r.slip, r.slip, jsonb_build_object('file', r.file_name, 'kind', r.kind));
  return null;
end
$$;
create trigger slip_files_track after insert or update or delete on public.slip_files
  for each row execute function public.slip_files_track();

create or replace function public.slip_files_stamp()
returns trigger language plpgsql security definer set search_path = ''
as $$
begin
  select m.slip into new.uploaded_by from public.members m where m.user_id = auth.uid();
  return new;
end
$$;
create trigger slip_files_stamp before insert on public.slip_files
  for each row execute function public.slip_files_stamp();
