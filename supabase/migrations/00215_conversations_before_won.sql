-- Funnel health: how many real conversations happen before a deal is WON,
-- by lead source (Kyle 12/18). Cohort = source; each won deal counts its
-- phone conversations (call_events classified 'conversation', either
-- direction) that happened before the sale date. Buckets 0 / 1 / 2 / 3–4 / 5+.
-- Also returns outbound dials before the sale (effort) and the share of won
-- deals that closed with no conversation at all (self-serve / text / email).
create or replace function public.conversations_before_won_by_source(
  p_from timestamptz, p_to timestamptz, p_owner_pd bigint default null, p_exclude_hotlist boolean default false
) returns table(
  source text, won bigint, convos bigint, avg_convos numeric, median_convos numeric,
  n0 bigint, n1 bigint, n2 bigint, n3_4 bigint, n5p bigint, dials bigint, avg_dials numeric, avg_days_to_close numeric
) language sql stable security definer set search_path = public as $$
with w as (
  select dd.id, dd.pipedrive_deal_id, coalesce(ds.name, 'Unknown') as source,
         coalesce(dd.sold_at, dd.won_at) as sold, coalesce(dd.pd_add_time, dd.created_at) as created
  from crm_deals dd
  left join deal_sources ds on ds.id = dd.source_id
  where dd.status = 'won'
    and coalesce(dd.sold_at, dd.won_at) >= p_from
    and coalesce(dd.sold_at, dd.won_at) < p_to
    and (p_owner_pd is null or dd.owner_pipedrive_id = p_owner_pd)
    and not (p_exclude_hotlist and ds.name ilike 'hot list import')
    and coalesce(ds.name, '') <> 'Existing customer'
),
per_deal as (
  select w.id, w.source,
         count(ce.id) filter (where ce.classification = 'conversation') as convos,
         count(ce.id) filter (where ce.direction = 'outgoing') as dials,
         greatest(0, extract(epoch from (w.sold - w.created)) / 86400) as days
  from w
  left join call_events ce
    on (ce.crm_deal_id = w.id or (w.pipedrive_deal_id is not null and ce.deal_id = w.pipedrive_deal_id))
   and ce.started_at < w.sold + interval '1 day' -- same-day calls count; the sale date is a date
  group by w.id, w.source, w.sold, w.created
)
select source,
       count(*) as won,
       sum(convos) as convos,
       round(avg(convos)::numeric, 2) as avg_convos,
       round((percentile_cont(0.5) within group (order by convos))::numeric, 1) as median_convos,
       count(*) filter (where convos = 0) as n0,
       count(*) filter (where convos = 1) as n1,
       count(*) filter (where convos = 2) as n2,
       count(*) filter (where convos between 3 and 4) as n3_4,
       count(*) filter (where convos >= 5) as n5p,
       sum(dials) as dials,
       round(avg(dials)::numeric, 2) as avg_dials,
       round(avg(days)::numeric, 0) as avg_days_to_close
from per_deal
group by source
order by won desc
$$;
