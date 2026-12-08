-- Rep KPI scorecards (Kyle 12/8): four KPIs per rep, reviewed Monday mornings,
-- recorded monthly. Admin-only until approved.
--   1. Sales volume — units OR revenue goal per rep per month (either counts)
--   2. Engagement — MTD average productive share ≥ 80% (below 65% = very bad)
--   3. Lead handling — 80% attempted / 20% contacted, weighted by lead share
--   4. Call reviews — average scorecard ≥ 3 / 5

-- Nightly engagement rollup so month views don't recompute 20+ days on read.
create table if not exists rep_engagement_daily (
  rep_email text not null,
  day date not null,
  observed_s int not null default 0,
  productive_s int not null default 0,
  engaged_s int not null default 0,
  talking_s int not null default 0,
  dialing_s int not null default 0,
  idle_s int not null default 0,
  away_s int not null default 0,
  productive_pct numeric,
  dials int not null default 0,
  connects int not null default 0,
  computed_at timestamptz not null default now(),
  primary key (rep_email, day)
);
alter table rep_engagement_daily enable row level security;

-- Per-rep monthly goals; a month without a row inherits the latest earlier row.
create table if not exists rep_kpi_goals (
  rep_id uuid not null references reps(id) on delete cascade,
  month date not null,                      -- first of month
  unit_goal int,
  revenue_goal_cents bigint,
  set_by text,
  updated_at timestamptz not null default now(),
  primary key (rep_id, month)
);
alter table rep_kpi_goals enable row level security;

-- Monthly snapshots for long-term tracking (locked once the month is over).
create table if not exists rep_kpi_monthly (
  rep_id uuid not null references reps(id) on delete cascade,
  month date not null,
  data jsonb not null,
  locked boolean not null default false,
  computed_at timestamptz not null default now(),
  primary key (rep_id, month)
);
alter table rep_kpi_monthly enable row level security;

-- Thresholds + rep visibility live with the other engagement knobs.
update rep_activity_config set config = config || jsonb_build_object('kpi', jsonb_build_object(
  'engagement_good', 80, 'engagement_bad', 65, 'attempt_target', 80, 'contact_target', 20, 'review_min', 3, 'rep_visible', false
)) where id = true and not (config ? 'kpi');

-- 01:05 PT nightly: roll up yesterday (and today so far) for every rep.
select cron.unschedule(jobid) from cron.job where jobname = 'engagement-rollup-nightly';
select cron.schedule(
  'engagement-rollup-nightly',
  '5 9 * * *',
  $$select net.http_get(url := 'https://lpo-sales-engine.vercel.app/api/cron/engagement-rollup', headers := jsonb_build_object('Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name='cron_secret')), timeout_milliseconds := 115000)$$
);
-- Hourly during the day too, so the KPI page's MTD engagement is fresh (cheap: one day).
select cron.unschedule(jobid) from cron.job where jobname = 'engagement-rollup-today';
select cron.schedule(
  'engagement-rollup-today',
  '40 * * * *',
  $$select net.http_get(url := 'https://lpo-sales-engine.vercel.app/api/cron/engagement-rollup?today=1', headers := jsonb_build_object('Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name='cron_secret')), timeout_milliseconds := 115000)$$
);
