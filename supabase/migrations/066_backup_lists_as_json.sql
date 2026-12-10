-- 066: backup_tables and backup_storage_objects return one JSON value, so long lists
-- are not cut off at the API's 1,000-row limit.
drop function if exists public.backup_tables();
drop function if exists public.backup_storage_objects();

create function public.backup_tables()
returns jsonb language plpgsql security definer set search_path = '' as $$
declare t text; n bigint; res jsonb := '[]'::jsonb;
begin
  for t in select c.relname from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p') order by 1 loop
    execute format('select count(*) from public.%I', t) into n;
    res := res || jsonb_build_object('name', t, 'rows', n);
  end loop;
  return res;
end $$;

create function public.backup_storage_objects()
returns jsonb language sql security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('b', o.bucket_id, 'n', o.name, 's', coalesce((o.metadata->>'size')::bigint, 0)) order by o.bucket_id, o.name), '[]'::jsonb)
  from storage.objects o
  where o.bucket_id <> 'backups' and o.name not like '%.emptyFolderPlaceholder';
$$;

revoke all on function public.backup_tables(), public.backup_storage_objects() from public, anon, authenticated;
grant execute on function public.backup_tables(), public.backup_storage_objects() to service_role;
