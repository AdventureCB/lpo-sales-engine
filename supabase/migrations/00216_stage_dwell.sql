-- Funnel health: how many OPEN deals sit in each named stage and for how
-- long (Kyle 12/28: monitor Cold / Warm / Hot). Days in stage =
-- now − stage_changed_at (lead creation when the stage stamp is missing —
-- ~10% of Qualified-pipeline rows predate the stamp). Buckets: ≤7, 8–14,
-- 15–30, 31–60, 61–90, 91–180, 180+ days. Optional owner filter.
create or replace function public.stage_dwell(p_stage_names text[], p_owner_pd bigint default null)
returns table(
  stage text, stage_id uuid, deals bigint, value_cents bigint, median_days numeric, oldest_days numeric,
  d0_7 bigint, d8_14 bigint, d15_30 bigint, d31_60 bigint, d61_90 bigint, d91_180 bigint, d180p bigint,
  touched_7d bigint -- deals with any activity in the last 7 days (are we working them?)
) language sql stable security definer set search_path = public as $$
with d as (
  select s.name as stage, s.id as stage_id, dd.id, coalesce(dd.value_cents, 0) as value_cents,
         extract(epoch from (now() - coalesce(dd.stage_changed_at, dd.pd_add_time, dd.created_at))) / 86400 as days,
         (dd.last_activity_at >= now() - interval '7 days') as touched
  from crm_deals dd
  join crm_stages s on s.id = dd.stage_id
  where dd.status = 'open'
    and lower(trim(s.name)) = any (select lower(trim(x)) from unnest(p_stage_names) x)
    and (p_owner_pd is null or dd.owner_pipedrive_id = p_owner_pd)
)
select stage, stage_id,
       count(*) as deals,
       sum(value_cents)::bigint as value_cents,
       round((percentile_cont(0.5) within group (order by days))::numeric, 0) as median_days,
       round(max(days)::numeric, 0) as oldest_days,
       count(*) filter (where days <= 7) as d0_7,
       count(*) filter (where days > 7 and days <= 14) as d8_14,
       count(*) filter (where days > 14 and days <= 30) as d15_30,
       count(*) filter (where days > 30 and days <= 60) as d31_60,
       count(*) filter (where days > 60 and days <= 90) as d61_90,
       count(*) filter (where days > 90 and days <= 180) as d91_180,
       count(*) filter (where days > 180) as d180p,
       count(*) filter (where touched) as touched_7d
from d
group by stage, stage_id
$$;
