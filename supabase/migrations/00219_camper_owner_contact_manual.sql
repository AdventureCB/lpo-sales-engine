-- Demo Finder: reps can correct a camper owner's name / phone / email. Once
-- edited by hand the nightly Shopify sync must not put the old values back
-- (same idea as address_manual, migration 00143-era).
alter table camper_owners add column if not exists contact_manual boolean not null default false;
