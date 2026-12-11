-- Intake "assigned" action (Kyle 12/11): a lead-intent signal (demo request,
-- booking, saved build, abandoned cart, inbound email…) that lands on an OPEN
-- deal sitting unassigned in the pool now assigns the deal to a rep instead of
-- leaving a note nobody will read. The audit row records it as 'assigned'.
alter table intake_events drop constraint if exists intake_events_action_check;
alter table intake_events add constraint intake_events_action_check
  check (action in ('created', 'noted', 'reopened', 'skipped', 'error', 'processing', 'assigned'));
