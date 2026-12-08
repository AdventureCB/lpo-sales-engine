-- Gorgias fires ticket-created, ticket-message-created and ticket-updated within
-- the same second; three concurrent syncs each ran intake and created three
-- deals for one email (mebcharmd, 12/8). Two guards:
--   1. a per-ticket sync claim (60 s lease) so only one worker syncs a ticket at a time;
--   2. intake_events gains a 'processing' action so processIntake can claim an
--      external id BEFORE doing work (the unique index then rejects the twin).
create table if not exists gorgias_sync_claims (
  ticket_id bigint primary key,
  claimed_at timestamptz not null default now()
);
alter table gorgias_sync_claims enable row level security;

create or replace function public.gorgias_claim_ticket(p_ticket bigint)
returns boolean language plpgsql security definer set search_path = public as $$
declare got bigint;
begin
  insert into gorgias_sync_claims (ticket_id, claimed_at) values (p_ticket, now())
  on conflict (ticket_id) do update set claimed_at = now()
    where gorgias_sync_claims.claimed_at < now() - interval '60 seconds'
  returning ticket_id into got;
  return got is not null;
end;
$$;
create or replace function public.gorgias_release_ticket(p_ticket bigint)
returns void language sql security definer set search_path = public as $$
  delete from gorgias_sync_claims where ticket_id = p_ticket;
$$;

alter table intake_events drop constraint if exists intake_events_action_check;
alter table intake_events add constraint intake_events_action_check
  check (action in ('created', 'noted', 'reopened', 'skipped', 'error', 'processing'));
