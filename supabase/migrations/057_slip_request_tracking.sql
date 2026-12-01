-- Dock Master tab (Admin page): admins can mark each slip request's status and keep notes on it.
alter table public.slip_requests add column if not exists status text not null default 'new'
  check (status in ('new', 'contacted', 'booked', 'declined'));
alter table public.slip_requests add column if not exists admin_note text not null default '';
alter table public.slip_requests add column if not exists updated_at timestamptz;
alter table public.slip_requests add column if not exists handled_by text;

drop policy if exists slip_requests_admin_update on public.slip_requests;
create policy slip_requests_admin_update on public.slip_requests for update to authenticated
  using ((select public.is_admin())) with check ((select public.is_admin()));
grant update (status, admin_note, updated_at, handled_by) on public.slip_requests to authenticated;
