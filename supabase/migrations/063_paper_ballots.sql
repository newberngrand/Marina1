-- Paper ballots: an admin records a vote that was cast on paper, optionally with a photo/scan of the ballot.
-- Works on every ballot. The same rules apply as online (one vote per slip, voting slips only, not ineligible,
-- one of the ballot's choices); cast_at is the date the paper ballot was received, entered_at when it was typed in.
-- A paper vote entered by mistake can be removed by an admin; the Activity Log keeps who removed it and a full copy.
-- Photos live in marina-docs under paper-ballots/<event id>/.

alter table public.votes drop constraint if exists votes_cast_via_check;
alter table public.votes add constraint votes_cast_via_check check (cast_via in ('website', 'email', 'paper'));
alter table public.votes add column if not exists paper_photo text;
alter table public.votes add column if not exists paper_thumb text;
alter table public.votes add column if not exists paper_note text;
alter table public.votes add column if not exists entered_at timestamptz;

create or replace function public.record_paper_vote(
  p_event uuid, p_slip text, p_choice text,
  p_received_at timestamptz default null, p_voter_name text default null, p_note text default null,
  p_photo text default null, p_thumb text default null)
returns public.votes
language plpgsql security definer set search_path = ''
as $$
declare
  e public.events;
  m public.members;
  v public.votes;
  why text;
  target text := upper(trim(coalesce(p_slip, '')));
  nm text := nullif(regexp_replace(trim(coalesce(p_voter_name, '')), '\s+', ' ', 'g'), '');
  recv timestamptz := coalesce(p_received_at, now());
begin
  if not public.is_admin() then
    raise exception 'Only admins can record paper ballots.' using errcode = 'P0001';
  end if;
  select * into e from public.events where id = p_event for share;
  if e.id is null or e.event_type <> 'vote' then
    raise exception 'That ballot was not found.' using errcode = 'P0001';
  end if;
  select * into m from public.members where slip = target;
  if m.slip is null then
    raise exception 'There is no slip %.', target using errcode = 'P0001';
  end if;
  if not m.active or m.is_admin then
    raise exception 'Slip % is not an active voting slip.', target using errcode = 'P0001';
  end if;
  if not (m.member_class = any (e.audience)) then
    raise exception 'Slip % is not in the group this ballot is for.', target using errcode = 'P0001';
  end if;
  if m.member_class = 'certificated' then
    nm := null;
    if not m.can_vote then
      raise exception 'Slip % is a non-voting slip.', target using errcode = 'P0001';
    end if;
    select x.reason into why from public.vote_exclusions x where x.event_id = e.id and x.slip = target;
    if found then
      raise exception 'Slip % is not eligible to vote on this ballot (%).', target, why using errcode = 'P0001';
    end if;
  elsif nm is null then
    raise exception 'Slip % is a shared login, so please type the voter''s name from the ballot.', target using errcode = 'P0001';
  end if;
  if not (p_choice = any (public.ballot_choices(e))) then
    raise exception 'That is not one of the choices on this ballot.' using errcode = 'P0001';
  end if;
  if recv > now() + interval '5 minutes' then
    raise exception 'The date received can''t be in the future.' using errcode = 'P0001';
  end if;

  insert into public.votes (event_id, slip, choice, cast_at, cast_by, cast_via, voter_name, paper_note, paper_photo, paper_thumb, entered_at)
  values (e.id, target, p_choice, recv, auth.uid(), 'paper', left(nm, 80), nullif(trim(coalesce(p_note, '')), ''),
          nullif(p_photo, ''), nullif(p_thumb, ''), now())
  returning * into v;

  -- Mark the automatic "Voted" log entry as a paper ballot.
  update public.activity_log set details = details || jsonb_build_object('paper', true, 'voter', nm)
   where action = 'vote_cast' and target_id = e.id::text and details->>'slip' = target and at = now()
     and user_id is not distinct from auth.uid();
  return v;
exception
  when unique_violation then
    if nm is not null then
      raise exception 'Someone named % has already voted for slip % on this ballot.', nm, target using errcode = 'P0001';
    end if;
    raise exception 'Slip % has already voted on this ballot. Votes can''t be changed.', target using errcode = 'P0001';
end
$$;
revoke all on function public.record_paper_vote(uuid, text, text, timestamptz, text, text, text, text) from public, anon;
grant execute on function public.record_paper_vote(uuid, text, text, timestamptz, text, text, text, text) to authenticated;

-- Add or replace the photo / note on a paper vote.
create or replace function public.set_paper_vote_photo(p_vote uuid, p_photo text, p_thumb text)
returns void language plpgsql security definer set search_path = ''
as $$
begin
  if not public.is_admin() then raise exception 'Only admins can do this.' using errcode = 'P0001'; end if;
  update public.votes set paper_photo = nullif(p_photo, ''), paper_thumb = nullif(p_thumb, '')
   where id = p_vote and cast_via = 'paper';
  if not found then raise exception 'That paper ballot was not found.' using errcode = 'P0001'; end if;
end
$$;
revoke all on function public.set_paper_vote_photo(uuid, text, text) from public, anon;
grant execute on function public.set_paper_vote_photo(uuid, text, text) to authenticated;

-- Remove a paper vote entered by mistake. Online and email votes can't be removed this way.
create or replace function public.delete_paper_vote(p_vote uuid)
returns void language plpgsql security definer set search_path = ''
as $$
declare v public.votes; t text;
begin
  if not public.is_admin() then raise exception 'Only admins can do this.' using errcode = 'P0001'; end if;
  select * into v from public.votes where id = p_vote;
  if v.id is null then raise exception 'That vote was not found (it may already be removed).' using errcode = 'P0001'; end if;
  if v.cast_via <> 'paper' then raise exception 'Only paper ballots entered by an admin can be removed.' using errcode = 'P0001'; end if;
  select e.title into t from public.events e where e.id = v.event_id;
  delete from public.votes where id = v.id;
  insert into public.activity_log (user_id, slip, is_member, action, target_type, target_id, target_label, details)
  values (auth.uid(), public.my_slip(), true, 'paper_vote_removed', 'event', v.event_id::text, t,
          jsonb_build_object('slip', v.slip, 'choice', v.choice, 'voter', v.voter_name, 'vote', to_jsonb(v)));
end
$$;
revoke all on function public.delete_paper_vote(uuid) from public, anon;
grant execute on function public.delete_paper_vote(uuid) to authenticated;
