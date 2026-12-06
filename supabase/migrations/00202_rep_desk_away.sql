-- Away-from-desk sessions (Kyle 12/5): reps log time they're working but not
-- at the computer — meetings, showroom walk-ins, other (with a note) — from a
-- pinned sidebar button. Shows up as its own block in the engagement readout
-- (not idle, not counted toward the 4h calling KPI).
create table if not exists rep_desk_away (
  id uuid primary key default gen_random_uuid(),
  rep_email text not null,
  reason text not null check (reason in ('meeting', 'showroom', 'other')),
  note text,
  started_at timestamptz not null default now(),
  ended_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists idx_rep_desk_away_rep_day on rep_desk_away (rep_email, started_at desc);
-- One open session per rep at a time.
create unique index if not exists uq_rep_desk_away_open on rep_desk_away (rep_email) where ended_at is null;
alter table rep_desk_away enable row level security;
