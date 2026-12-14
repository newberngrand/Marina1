-- 079: Move an open board review (the older "Upload a Document for Review" system, doc_reviews)
-- into the Document Library. The library edge function copies the file into the library bucket
-- as <p_doc>/..., then calls this. It runs as the board member doing the move, so the Library
-- records them and its own rules apply. The new document is board only and open for editing
-- online; board reviewers become its approvers with the same due date (not yet sent, so it can be
-- made editable first); earlier responses go into its history; and the old review is closed so its
-- reminder emails stop.

create or replace function public.lib_import_review(p_review uuid, p_doc uuid, p_path text, p_by uuid)
returns uuid language plpgsql security definer set search_path = '' as $$
declare r public.doc_reviews; slips text[]; cat text; x record; owner text;
begin
  select * into r from public.doc_reviews where id = p_review for update;
  if r.id is null or not r.board then raise exception 'That board review doesn''t exist.'; end if;
  if r.status <> 'open' then raise exception 'Only open reviews can be moved into the Library.'; end if;
  perform set_config('request.jwt.claim.sub', p_by::text, true);
  perform set_config('request.jwt.claims', json_build_object('sub', p_by, 'role', 'authenticated')::text, true);
  if not public.is_board() then raise exception 'Only board members can move board reviews into the Library.'; end if;

  cat := case when r.title ~* 'bylaw' then 'bylaws' when r.title ~* 'polic' then 'policies' when r.title ~* 'rule' then 'rules'
              when r.title ~* 'minutes' then 'minutes' when r.title ~* 'insurance' then 'insurance' else 'other' end;
  select m.slip into owner from public.members m where m.slip = r.created_by_slip and m.active and m.is_board;
  insert into public.lib_docs (id, title, description, category, visibility, owner_slip, editable)
  values (p_doc, left(trim(r.title), 200), left(coalesce(r.message, ''), 2000), cat, 'board', owner, true);
  perform public.lib_add_version(p_doc, p_path, r.file_name, r.mime_type, r.size_bytes,
    'From the board review started ' || to_char(r.created_at at time zone 'America/New_York', 'FMMonth FMDD, YYYY'));

  select array_agg(distinct dr.slip) into slips from public.doc_reviewers dr
    join public.members m on m.slip = dr.slip and m.active and m.is_board
   where dr.review_id = p_review;
  if slips is not null then perform public.lib_set_review(p_doc, slips, 'all', r.due_date, null); end if;

  for x in select name, slip, decision, comment, responded_at from public.doc_reviewers
            where review_id = p_review and decision is not null order by responded_at loop
    insert into public.lib_history (doc_id, at, slip, name, action, detail)
    values (p_doc, coalesce(x.responded_at, now()), x.slip, x.name, 'earlier_review',
            case x.decision when 'approved' then 'Approved' when 'changes' then 'Requested changes' else 'Commented' end ||
            coalesce(': ' || nullif(trim(x.comment), ''), ''));
  end loop;

  perform public.lib_log(p_doc, 'imported', 'Moved in from the Board page review; the earlier review was closed');
  update public.doc_reviews set status = 'closed', updated_at = now() where id = p_review;
  return p_doc;
end $$;
revoke all on function public.lib_import_review(uuid, uuid, text, uuid) from public, anon, authenticated;
grant execute on function public.lib_import_review(uuid, uuid, text, uuid) to service_role;
