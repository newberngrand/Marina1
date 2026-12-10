-- 065_backups: Admin > Maintenance. Backups of the database, uploaded files and the
-- website files, made by hand ("Back up now") or on a schedule, kept in the private
-- "backups" storage bucket and optionally copied to Google Drive.
-- The work is done by the "backup" edge function; pg_cron calls it every minute
-- only when a backup is due or unfinished.

create extension if not exists pg_cron;

-- One row: the schedule and retention.
create table if not exists public.backup_settings (
  id int primary key default 1 check (id = 1),
  enabled boolean not null default true,
  frequency text not null default 'weekly' check (frequency in ('daily', 'weekly')),
  weekday int not null default 0 check (weekday between 0 and 6),   -- 0 = Sunday
  hour int not null default 2 check (hour between 0 and 23),        -- Eastern time
  keep_count int not null default 8 check (keep_count between 1 and 60),
  drive_keep int not null default 12 check (drive_keep between 1 and 520),
  notify_email text,
  last_slot timestamp,          -- Eastern local time of the last scheduled slot handled
  updated_at timestamptz not null default now(),
  updated_by_slip text
);
insert into public.backup_settings (id) values (1) on conflict do nothing;
alter table public.backup_settings enable row level security;
drop policy if exists backup_settings_admin_read on public.backup_settings;
create policy backup_settings_admin_read on public.backup_settings for select to authenticated using ((select public.is_admin()));

-- One row: secrets only the edge function (service role) can read. No policies on purpose.
create table if not exists public.backup_secrets (
  id int primary key default 1 check (id = 1),
  cron_token text not null default encode(extensions.gen_random_bytes(24), 'hex'),
  google_client_id text,
  google_client_secret text,
  google_refresh_token text,
  google_account text,
  drive_root_id text,
  oauth_state text,
  oauth_state_until timestamptz,
  oauth_by uuid,
  lease_until timestamptz
);
insert into public.backup_secrets (id) values (1) on conflict do nothing;
alter table public.backup_secrets enable row level security;
revoke all on public.backup_secrets from anon, authenticated;

-- One row per backup.
create table if not exists public.backups (
  id text primary key,                       -- folder name in the bucket, e.g. 2026-12-14_020000
  kind text not null check (kind in ('manual', 'scheduled')),
  status text not null default 'queued' check (status in ('queued', 'running', 'done', 'failed')),
  created_at timestamptz not null default now(),
  finished_at timestamptz,
  started_by uuid,
  started_by_slip text,
  note text,
  keep boolean not null default false,       -- pinned: never removed by the "keep the last N" rule
  stored boolean not null default true,      -- the copy in the backups bucket still exists
  tasks jsonb not null default '[]',         -- work still to do
  task_total int not null default 0,
  task_fails int not null default 0,
  files jsonb not null default '[]',         -- [{p: path inside the backup, s: bytes}]
  table_count int,
  row_count bigint,
  file_count int,
  size_bytes bigint not null default 0,
  error text,
  drive_status text not null default 'off' check (drive_status in ('off', 'pending', 'running', 'done', 'failed', 'removed')),
  drive_folder_id text,
  drive_folders jsonb not null default '{}',
  drive_done int not null default 0,
  drive_error text,
  drive_finished_at timestamptz
);
create index if not exists backups_created_idx on public.backups (created_at desc);
alter table public.backups enable row level security;
drop policy if exists backups_admin_read on public.backups;
create policy backups_admin_read on public.backups for select to authenticated using ((select public.is_admin()));

-- Private bucket; admins may read (download) its files, only the edge function writes.
insert into storage.buckets (id, name, public) values ('backups', 'backups', false) on conflict (id) do nothing;
drop policy if exists "backups admin read" on storage.objects;
create policy "backups admin read" on storage.objects for select to authenticated
  using (bucket_id = 'backups' and (select public.is_admin()));

-- The most recent scheduled slot (Eastern local time) at or before now.
create or replace function public.backup_slot(p_frequency text, p_weekday int, p_hour int, p_at timestamptz default now())
returns timestamp language plpgsql stable set search_path = '' as $$
declare
  loc timestamp := p_at at time zone 'America/New_York';
  slot timestamp := date_trunc('day', loc) + make_interval(hours => p_hour);
begin
  if p_frequency = 'weekly' then
    slot := slot - make_interval(days => ((extract(dow from loc)::int - p_weekday + 7) % 7));
    if slot > loc then slot := slot - interval '7 days'; end if;
  elsif slot > loc then
    slot := slot - interval '1 day';
  end if;
  return slot;
end $$;

-- After the schedule changes: count the latest past slot as handled, so the next run is the next one.
create or replace function public.backup_reset_slot()
returns void language sql security definer set search_path = '' as $$
  update public.backup_settings s set last_slot = public.backup_slot(s.frequency, s.weekday, s.hour) where id = 1;
$$;
select public.backup_reset_slot();

-- For the Maintenance page: next run, storage use and Google Drive state (no secrets).
create or replace function public.backup_overview()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare s public.backup_settings; k public.backup_secrets; nxt timestamp; res jsonb;
begin
  if not public.is_admin() then raise exception 'Only board administrators can do this.'; end if;
  select * into s from public.backup_settings where id = 1;
  select * into k from public.backup_secrets where id = 1;
  nxt := public.backup_slot(s.frequency, s.weekday, s.hour) + case when s.frequency = 'weekly' then interval '7 days' else interval '1 day' end;
  select jsonb_build_object(
    'next_run', case when s.enabled then (nxt at time zone 'America/New_York') end,
    'buckets', coalesce((select jsonb_object_agg(bucket_id, b) from (
        select bucket_id, sum(coalesce((metadata->>'size')::bigint, 0)) b from storage.objects group by bucket_id) x), '{}'::jsonb),
    'db_bytes', pg_database_size(current_database()),
    'drive_client_id', k.google_client_id,
    'drive_has_secret', k.google_client_secret is not null,
    'drive_connected', k.google_refresh_token is not null,
    'drive_account', k.google_account,
    'drive_root_id', k.drive_root_id,
    'callback_url', 'https://afejychfqezorwyqfcsh.supabase.co/functions/v1/backup/oauth'
  ) into res;
  return res;
end $$;
revoke all on function public.backup_overview() from public, anon;
grant execute on function public.backup_overview() to authenticated;

-- ---- Helpers for the edge function only (service role) ----

-- Every public table with an exact row count.
create or replace function public.backup_tables()
returns table (name text, row_count bigint) language plpgsql security definer set search_path = '' as $$
declare t text;
begin
  for t in select c.relname from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p') order by 1 loop
    name := t;
    execute format('select count(*) from public.%I', t) into row_count;
    return next;
  end loop;
end $$;

-- One page of a table as a JSON array, in primary-key order when there is one.
create or replace function public.backup_table_page(t text, off int, lim int)
returns json language plpgsql security definer set search_path = '' as $$
declare ord text; res json;
begin
  if not exists (select 1 from pg_class c where c.relnamespace = 'public'::regnamespace and c.relname = t and c.relkind in ('r', 'p')) then
    raise exception 'No table %', t;
  end if;
  select string_agg(format('%I', a.attname), ', ' order by array_position(i.indkey::int2[], a.attnum)) into ord
  from pg_index i join pg_attribute a on a.attrelid = i.indrelid and a.attnum = any (i.indkey)
  where i.indrelid = format('public.%I', t)::regclass and i.indisprimary;
  execute format('select coalesce(json_agg(x), ''[]''::json) from (select * from public.%I order by %s offset %s limit %s) x',
                 t, coalesce(ord, 'ctid'), off, lim) into res;
  return res;
end $$;

-- Every stored file outside the backups bucket.
create or replace function public.backup_storage_objects()
returns table (bucket text, name text, size bigint) language sql security definer set search_path = '' as $$
  select o.bucket_id, o.name, coalesce((o.metadata->>'size')::bigint, 0)
  from storage.objects o
  where o.bucket_id <> 'backups' and o.name not like '%.emptyFolderPlaceholder'
  order by 1, 2;
$$;

-- What is needed to rebuild the database's structure: every migration applied, and the current
-- tables, columns, constraints, indexes, policies, functions, triggers, buckets and scheduled jobs.
create or replace function public.backup_schema()
returns jsonb language sql security definer set search_path = '' as $$
  select jsonb_build_object(
    'made_at', now(),
    'postgres', version(),
    'migrations', (select jsonb_agg(jsonb_build_object('version', version, 'name', name, 'statements', statements) order by version) from supabase_migrations.schema_migrations),
    'columns', (select jsonb_agg(jsonb_build_object('table', table_name, 'column', column_name, 'type', data_type, 'udt', udt_name, 'nullable', is_nullable, 'default', column_default) order by table_name, ordinal_position)
                from information_schema.columns where table_schema = 'public'),
    'constraints', (select jsonb_agg(jsonb_build_object('table', conrelid::regclass::text, 'name', conname, 'def', pg_get_constraintdef(oid)))
                    from pg_constraint where connamespace = 'public'::regnamespace and conrelid <> 0),
    'indexes', (select jsonb_agg(jsonb_build_object('table', tablename, 'name', indexname, 'def', indexdef)) from pg_indexes where schemaname = 'public'),
    'policies', (select jsonb_agg(to_jsonb(p)) from pg_policies p where schemaname in ('public', 'storage')),
    'functions', (select jsonb_agg(jsonb_build_object('name', p.proname, 'def', pg_get_functiondef(p.oid)))
                  from pg_proc p where p.pronamespace = 'public'::regnamespace and p.prokind in ('f', 'p')
                  and not exists (select 1 from pg_depend d where d.objid = p.oid and d.deptype = 'e')),
    'triggers', (select jsonb_agg(jsonb_build_object('table', tgrelid::regclass::text, 'name', tgname, 'def', pg_get_triggerdef(oid)))
                 from pg_trigger where not tgisinternal and tgrelid in (select oid from pg_class where relnamespace = 'public'::regnamespace)),
    'buckets', (select jsonb_agg(to_jsonb(b)) from storage.buckets b),
    'cron_jobs', (select jsonb_agg(jsonb_build_object('name', jobname, 'schedule', schedule, 'command', command)) from cron.job)
  );
$$;

-- Only one worker at a time.
create or replace function public.backup_take_lease(secs int)
returns boolean language sql security definer set search_path = '' as $$
  with u as (
    update public.backup_secrets set lease_until = now() + make_interval(secs => secs)
    where id = 1 and (lease_until is null or lease_until < now()) returning 1)
  select exists (select 1 from u);
$$;
create or replace function public.backup_release_lease()
returns void language sql security definer set search_path = '' as $$
  update public.backup_secrets set lease_until = null where id = 1;
$$;

-- Run by pg_cron every minute: queue a scheduled backup when its slot arrives, and wake the
-- edge function while a backup or a Google Drive copy is unfinished.
create or replace function public.backup_cron()
returns void language plpgsql security definer set search_path = '' as $$
declare s public.backup_settings; slot timestamp; tok text; lease timestamptz;
begin
  select * into s from public.backup_settings where id = 1;
  if s.enabled then
    slot := public.backup_slot(s.frequency, s.weekday, s.hour);
    if s.last_slot is null or s.last_slot < slot then
      update public.backup_settings set last_slot = slot where id = 1;
      if not exists (select 1 from public.backups where status in ('queued', 'running')) then
        insert into public.backups (id, kind)
        values (to_char(now() at time zone 'America/New_York', 'YYYY-MM-DD_HH24MISS'), 'scheduled')
        on conflict do nothing;
      end if;
    end if;
  end if;
  select cron_token, lease_until into tok, lease from public.backup_secrets where id = 1;
  if (lease is null or lease < now()) and exists (
      select 1 from public.backups where status in ('queued', 'running') or drive_status in ('pending', 'running')) then
    perform net.http_post(
      url := 'https://afejychfqezorwyqfcsh.supabase.co/functions/v1/backup',
      headers := jsonb_build_object('Content-Type', 'application/json', 'x-backup-token', tok),
      body := '{"action":"work"}'::jsonb,
      timeout_milliseconds := 10000);
  end if;
end $$;

revoke all on function public.backup_slot(text, int, int, timestamptz), public.backup_reset_slot(), public.backup_tables(),
  public.backup_table_page(text, int, int), public.backup_storage_objects(), public.backup_schema(),
  public.backup_take_lease(int), public.backup_release_lease(), public.backup_cron() from public, anon, authenticated;
grant execute on function public.backup_slot(text, int, int, timestamptz), public.backup_reset_slot(), public.backup_tables(),
  public.backup_table_page(text, int, int), public.backup_storage_objects(), public.backup_schema(),
  public.backup_take_lease(int), public.backup_release_lease() to service_role;

-- Schedule: the tick every minute, and a nightly tidy of pg_cron's own run history.
select cron.unschedule(jobid) from cron.job where jobname in ('backup-tick', 'cron-history-tidy');
select cron.schedule('backup-tick', '* * * * *', 'select public.backup_cron()');
select cron.schedule('cron-history-tidy', '17 4 * * *', $$delete from cron.job_run_details where end_time < now() - interval '7 days'$$);
