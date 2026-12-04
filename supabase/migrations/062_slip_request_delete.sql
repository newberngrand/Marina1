-- Admins can delete a slip request. The activity log keeps who deleted it, when, and a full copy of the request.
create or replace function public.slip_request_delete(p_id uuid)
returns void language plpgsql security definer set search_path = ''
as $$
declare r public.slip_requests;
begin
  if not public.is_admin() then raise exception 'Only admins can delete slip requests.' using errcode = 'P0001'; end if;
  select * into r from public.slip_requests where id = p_id;
  if r.id is null then raise exception 'That slip request was not found (it may already be deleted).' using errcode = 'P0001'; end if;
  delete from public.slip_requests where id = r.id;
  insert into public.activity_log (user_id, slip, is_member, action, target_type, target_id, target_label, details)
  values (auth.uid(), public.my_slip(), true, 'slip_request_deleted', 'slip_request', r.id::text,
          trim(r.first_name || ' ' || r.last_name) || coalesce(nullif(' (' || r.vessel_name || ')', ' ()'), ''),
          jsonb_build_object('email', r.email, 'arrival', r.arrival, 'request', to_jsonb(r)));
end
$$;
revoke execute on function public.slip_request_delete(uuid) from public, anon;
grant execute on function public.slip_request_delete(uuid) to authenticated;
