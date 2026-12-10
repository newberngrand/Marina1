-- Agents tab: editable subject and message text for an agent's alert email.
-- {count} in either is replaced with the number of messages found.
alter table public.agents add column if not exists email_subject text not null default '[Member Mail Alert] {count} new message(s) from slip owners' check (length(email_subject) between 1 and 200);
alter table public.agents add column if not exists email_body text not null default 'New mail from slip owners arrived in the bod@newberngrand.com mailbox:' check (length(email_body) <= 4000);
grant update (email_subject, email_body) on public.agents to authenticated;
