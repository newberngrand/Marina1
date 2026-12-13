-- 073: the shared LTC / STC passwords can only ever be set by an admin (admin-members
-- function). The guard_shared_password trigger on auth.users already refuses any other
-- change; this also makes sure no website user can touch the short unlock window the
-- admin tool opens.
revoke all on public.password_unlocks from anon, authenticated, public;
