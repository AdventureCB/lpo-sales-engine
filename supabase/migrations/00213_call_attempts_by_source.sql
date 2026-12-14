-- Funnel health: call attempts per lead, by source (Kyle 12/14). Same lead
-- definition as lead_handling_report (deal creation date in the window, by
-- owner, hot-list toggle). Attempt = an outbound call on the deal
-- (call_events by crm_deal_id, or the Pipedrive-era deal id). Buckets show
-- how hard each source's leads get worked: 0 / 1 / 2 / 3–4 / 5+ calls.
create or replace function public.call_attempts_by_source(
  p_from timestamptz, p_to timestamptz, p_owner_pd bigint default null, p_exclude_hotlist boolean default false
) returns table(
  source text, leads bigint, calls bigint, avg_calls numeric, median_calls numeric,
  n0 bigint, n1 bigint, n2 bigint, n3_4 bigint, n5p bigint, connected bigint -- connected = at least one call classified as a conversation
) language sql stable security definer set search_path = public as $$
with leads as (
  select dd.id, dd.pipedrive_deal_id, coalesce(ds.name, 'Unknown') as source
  from crm_deals dd
  left join deal_sources ds on ds.id = dd.source_id
  where coalesce(dd.pd_add_time, dd.created_at) >= p_from
    and coalesce(dd.pd_add_time, dd.created_at) < p_to
    and (p_owner_pd is null or dd.owner_pipedrive_id = p_owner_pd)
    and not (p_exclude_hotlist and ds.name ilike 'hot list import')
),
per_lead as (
  select l.id, l.source,
         count(ce.id) as calls,
         -- answered_at is set for voicemail / screener pickups too; a real conversation is the transcript classification.
         count(ce.id) filter (where ce.classification = 'conversation') as answered
  from leads l
  left join call_events ce on ce.direction = 'outgoing'
    and (ce.crm_deal_id = l.id or (l.pipedrive_deal_id is not null and ce.deal_id = l.pipedrive_deal_id))
  group by l.id, l.source
)
select source,
       count(*) as leads,
       sum(calls) as calls,
       round(avg(calls)::numeric, 2) as avg_calls,
       round((percentile_cont(0.5) within group (order by calls))::numeric, 1) as median_calls,
       count(*) filter (where calls = 0) as n0,
       count(*) filter (where calls = 1) as n1,
       count(*) filter (where calls = 2) as n2,
       count(*) filter (where calls between 3 and 4) as n3_4,
       count(*) filter (where calls >= 5) as n5p,
       count(*) filter (where answered > 0) as connected
from per_lead
group by source
order by leads desc
$$;
