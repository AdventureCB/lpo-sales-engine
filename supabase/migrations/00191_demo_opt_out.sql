-- Demo Finder (Kyle 12/3): owners who don't want to be contacted about demos
-- drop out of the list. Separate from DNC (they're customers; support and
-- order mail are fine) and from "willing" (which this clears).
alter table camper_owners add column if not exists demo_opt_out boolean not null default false;
alter table camper_owners add column if not exists demo_opt_out_at timestamptz;
alter table camper_owners add column if not exists demo_opt_out_by text;
alter table camper_owners add column if not exists demo_opt_out_reason text;
create index if not exists idx_camper_owners_demo_opt_out on camper_owners (demo_opt_out) where demo_opt_out;
