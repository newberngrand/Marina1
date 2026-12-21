-- 082: an optional picture for each event, shown as a thumbnail in the event
-- list and at the top of the event page. Pictures live in a private bucket;
-- anyone who can see the event can open its picture, and only admins can
-- add, replace or remove them. Path: <event id>/<random>.jpg
alter table public.events add column if not exists image_path text;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('event-images', 'event-images', false, 10485760, array['image/jpeg', 'image/png', 'image/webp', 'image/gif'])
on conflict (id) do nothing;

drop policy if exists event_images_read on storage.objects;
create policy event_images_read on storage.objects for select to authenticated using (
  bucket_id = 'event-images' and (
    (select public.is_admin())
    or exists (select 1 from public.events e where e.image_path = storage.objects.name and public.can_see_event(e.id))
  )
);
drop policy if exists event_images_admin_insert on storage.objects;
create policy event_images_admin_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'event-images' and (select public.is_admin()));
drop policy if exists event_images_admin_update on storage.objects;
create policy event_images_admin_update on storage.objects for update to authenticated
  using (bucket_id = 'event-images' and (select public.is_admin()))
  with check (bucket_id = 'event-images' and (select public.is_admin()));
drop policy if exists event_images_admin_delete on storage.objects;
create policy event_images_admin_delete on storage.objects for delete to authenticated
  using (bucket_id = 'event-images' and (select public.is_admin()));
