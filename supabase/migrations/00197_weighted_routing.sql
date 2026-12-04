-- Weighted lead routing — PREVIEW (Kyle 12/4). New leads go to the reps who
-- work them: share = f(attempt rate, contact rate, backlog) over the last 7
-- WORKING days, recomputed nightly, clamped to a floor/ceiling, applied as a
-- smooth weighted round-robin inside each engine. Ships OFF: shares are
-- computed and shown in Settings → Intake; routing stays equal until the
-- "Use weighted routing" switch is flipped.
--
-- Away (PTO / sick): one switch per rep. While away the rep is skipped by
-- every engine's rotation and the shared booking link; away days are
-- excluded from their rate window; their last share is frozen until return.

create table if not exists rep_away (
  id uuid primary key default gen_random_uuid(),
  rep_id uuid not null references reps(id) on delete cascade,
  start_date date not null,
  end_date date,                       -- null = until cleared
  reason text,
  set_by text,
  created_at timestamptz not null default now(),
  cleared_at timestamptz
);
create index if not exists idx_rep_away_rep on rep_away (rep_id, start_date);
alter table rep_away enable row level security;

-- One row per rep per nightly computation (history kept for the preview comparison).
create table if not exists routing_weights (
  computed_on date not null,
  rep_id uuid not null references reps(id) on delete cascade,
  pipedrive_user_id bigint,
  window_days int,                     -- working days actually counted
  leads int, attempted int, contacted int, untouched int,
  attempt_rate numeric, contact_rate numeric,
  score numeric, backlog_factor numeric,
  raw_share numeric, share numeric,    -- share after floor/ceiling (0..1)
  away boolean not null default false, -- frozen: carried from the previous computation
  blended boolean not null default false, -- too few leads: pulled toward the team average
  details jsonb,
  computed_at timestamptz not null default now(),
  primary key (computed_on, rep_id)
);
alter table routing_weights enable row level security;

insert into crm_sync_state (key, value, updated_at)
values ('routing_weights_config', jsonb_build_object(
  'enabled', false,
  'attempt_weight', 0.7, 'contact_weight', 0.3,
  'floor', 0.15, 'ceiling', 0.60,
  'backlog_full', 10, 'backlog_half', 25,
  'min_leads', 10, 'working_days', 7
), now())
on conflict (key) do nothing;

-- Per rep per Pacific day: leads created that day that the rep OWNS, and how
-- many were attempted / contacted (same definitions as lead_handling_report),
-- plus the rep's current untouched backlog of recent leads. Hot List Import
-- deals are excluded (they're pool deals, not routed leads).
create or replace function public.routing_weight_inputs(p_from timestamptz, p_to timestamptz)
returns table (rep_id uuid, pipedrive_user_id bigint, day date, leads bigint, attempted bigint, contacted bigint)
language sql stable security definer set search_path = public as $$
with leads as (
  select dd.id, dd.contact_id, dd.pipedrive_deal_id, dd.owner_pipedrive_id,
         coalesce(dd.pd_add_time, dd.created_at) as created_at
  from crm_deals dd
  left join deal_sources ds on ds.id = dd.source_id
  where coalesce(dd.pd_add_time, dd.created_at) >= p_from and coalesce(dd.pd_add_time, dd.created_at) < p_to
    and dd.owner_pipedrive_id is not null
    and coalesce(ds.name, '') not ilike 'hot list import'
),
attempts as (
  select crm_id, min(first_at) as first_at from (
    select l.id as crm_id, min(ce.started_at) as first_at
    from leads l join call_events ce on ce.direction = 'outgoing'
      and (ce.crm_deal_id = l.id or (l.pipedrive_deal_id is not null and ce.deal_id = l.pipedrive_deal_id))
    group by 1
    union all
    select a.deal_id as crm_id, min(a.occurred_at) as first_at
    from crm_activities a join leads l on l.id = a.deal_id
    where a.actor like '%@%' and a.due_at is null
      and (a.type = 'call'
           or (a.type = 'sms' and coalesce(a.meta->>'direction', 'outbound') <> 'inbound' and a.meta->>'campaign_send_id' is null)
           or (a.type = 'email' and coalesce(a.meta->>'direction', 'outbound') = 'outbound' and a.meta->>'campaign_send_id' is null))
    group by 1
  ) u where crm_id is not null group by crm_id
),
contacts as (
  select crm_id, min(first_at) as first_at from (
    select l.id as crm_id, min(ce.started_at) as first_at
    from leads l join call_events ce on (ce.crm_deal_id = l.id or (l.pipedrive_deal_id is not null and ce.deal_id = l.pipedrive_deal_id))
    where ce.disposition = 'connected' or (ce.classification = 'conversation' and (ce.disposition is null or ce.disposition = 'connected'))
    group by 1
    union all
    select l.id as crm_id, min(m.sent_at) as first_at
    from leads l join crm_contacts c on c.id = l.contact_id
    cross join lateral jsonb_array_elements(coalesce(c.phones, '[]'::jsonb)) p
    join sms_messages m on m.direction = 'incoming' and m.peer_phone = coalesce(p->>'e164', p->>'value')
    group by 1
    union all
    select l.id as crm_id, min(a.occurred_at) as first_at
    from leads l join crm_activities a on a.contact_id = l.contact_id and a.type = 'email' and a.meta->>'direction' = 'inbound'
    group by 1
  ) u where crm_id is not null group by crm_id
)
select r.id, l.owner_pipedrive_id, (l.created_at at time zone 'America/Los_Angeles')::date as day,
       count(*), count(a.crm_id), count(c.crm_id)
from leads l
join reps r on r.pipedrive_user_id = l.owner_pipedrive_id
left join attempts a on a.crm_id = l.id
left join contacts c on c.crm_id = l.id
group by 1, 2, 3;
$$;

-- Untouched recent leads per rep (the backlog factor): owned leads created in
-- the last 14 days with no attempt yet, still open.
create or replace function public.routing_backlog(p_days int default 14)
returns table (rep_id uuid, untouched bigint)
language sql stable security definer set search_path = public as $$
with x as (
  select rep_id, day, leads - attempted as untouched_day
  from routing_weight_inputs(now() - make_interval(days => p_days), now())
)
select rep_id, coalesce(sum(untouched_day), 0) from x group by 1;
$$;

select cron.unschedule(jobid) from cron.job where jobname = 'routing-weights-nightly';
select cron.schedule(
  'routing-weights-nightly',
  '30 9 * * *',
  $$select net.http_get(url := 'https://lpo-sales-engine.vercel.app/api/cron/routing-weights', headers := jsonb_build_object('Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name='cron_secret')), timeout_milliseconds := 115000)$$
);
