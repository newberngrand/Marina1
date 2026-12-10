-- 1. Counts for the Board button and the Board page tabs. board_status() now also returns
--    minutes_pending (minutes waiting for my approval) and docs_pending (board documents I still
--    need to review); "pending" is their total, shown on the Board button.
-- 2. Copies of board review documents in Google Drive. The site's Google Drive connection
--    (Admin > Maintenance, stored in backup_secrets) may only touch folders it made itself, so the
--    board keeps a folder tree under "New Bern Grand Marina board documents" in that Drive and
--    picks one folder per document. The "board-drive" edge function makes the folders and copies.

create or replace function public.board_status()
returns jsonb language sql stable security definer set search_path = ''
as $$
  with me as (select public.my_board_slip() slip),
  c as (
    select
      (select count(*) from public.documents d, me
        where me.slip is not null and d.approval_status = 'pending'
          and not exists (select 1 from public.document_approvals a
                          where a.document_id = d.id and a.slip = me.slip and a.approved_at is not null))
      + (select count(*) from public.minutes_drafts r, me
          where me.slip is not null and r.status = 'submitted' and r.document_id is null
            and not exists (select 1 from public.minutes_approvals a
                            where a.draft_id = r.id and a.slip = me.slip and a.approved_at is not null)) as minutes_pending,
      (select count(*) from public.doc_reviewers p join public.doc_reviews rv on rv.id = p.review_id, me
        where me.slip is not null and rv.board and rv.status = 'open' and p.slip = me.slip and p.decision is null) as docs_pending
  )
  select jsonb_build_object(
    'is_board', public.is_board(),
    'is_admin', public.is_admin(),
    'board_slip', (select slip from me),
    'minutes_pending', c.minutes_pending,
    'docs_pending', c.docs_pending,
    'pending', c.minutes_pending + c.docs_pending)
  from c
$$;

-- Where each board review document's Google Drive copy lives.
alter table public.doc_reviews add column if not exists drive_folder_id text;
alter table public.doc_reviews add column if not exists drive_file_id text;
alter table public.doc_reviews add column if not exists drive_url text;
alter table public.doc_reviews add column if not exists drive_status text check (drive_status in ('pending', 'copied', 'failed'));
alter table public.doc_reviews add column if not exists drive_error text;

-- The board's Drive folders (all made by the site, so its Drive connection can use them).
create table if not exists public.board_drive_folders (
  id         text primary key,                 -- the Google Drive folder id
  parent_id  text references public.board_drive_folders (id) on delete cascade,
  name       text not null check (length(trim(name)) between 1 and 120),
  is_root    boolean not null default false,
  is_default boolean not null default false,
  created_at timestamptz not null default now()
);
create unique index if not exists board_drive_folders_one_root on public.board_drive_folders (is_root) where is_root;
create unique index if not exists board_drive_folders_one_default on public.board_drive_folders (is_default) where is_default;
alter table public.board_drive_folders enable row level security;
drop policy if exists board_drive_folders_read on public.board_drive_folders;
create policy board_drive_folders_read on public.board_drive_folders for select to authenticated
  using ((select public.is_board()) or (select public.is_admin()));
revoke all on public.board_drive_folders from anon, authenticated;
grant select on public.board_drive_folders to authenticated;
