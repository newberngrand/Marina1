-- 072: remember when each login last chose its own password, so slip owners still on
-- the starting password (or one an admin set for them) must pick a new one at login.
--   * Any change of the login's password (portal, email reset link) sets password_changed_at.
--   * The admin "set password" tool clears it again afterwards (unless admins set their
--     own slip's password), so the owner is asked to choose their own.

alter table public.members add column if not exists password_changed_at timestamptz;

create or replace function public.note_password_change()
returns trigger language plpgsql security definer set search_path = ''
as $$
begin
  if new.encrypted_password is distinct from old.encrypted_password then
    update public.members set password_changed_at = now() where user_id = new.id;
  end if;
  return new;
end
$$;
revoke execute on function public.note_password_change() from public, anon, authenticated;

drop trigger if exists note_password_change on auth.users;
create trigger note_password_change after update of encrypted_password on auth.users
  for each row execute function public.note_password_change();

-- Earlier changes, from the activity log: members who changed or reset their own
-- password, and admins who set their own slip's password.
update public.members m
set password_changed_at = x.at
from (
  select coalesce(case when action = 'password_set' then target_id end, slip) as slip, max(at) as at
  from public.activity_log
  where action in ('change_password', 'reset_password_done')
     or (action = 'password_set' and target_id = slip)
  group by 1
) x
where m.slip = x.slip and m.password_changed_at is null;
