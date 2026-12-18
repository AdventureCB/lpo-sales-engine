-- Funnel health → call attempts per lead: two more toggles (Kyle 12/18).
--   p_require_phone    — only leads whose contact has a usable phone (an
--                        email-only lead can't be dialed, so it drags the
--                        "0 calls" bucket for reasons that aren't effort).
--   p_exclude_replied  — drop leads who wrote back (an inbound text from any
--                        of the contact's numbers, or an inbound email on the
--                        deal/contact) — those conversations moved to writing.
-- Postgres would keep the 4-arg version as an overload (ambiguous RPC), so
-- drop it first.
drop function if exists public.call_attempts_by_source(timestamptz, timestamptz, bigint, boolean);

create or replace function public.call_attempts_by_source(
  p_from timestamptz, p_to timestamptz, p_owner_pd bigint default null, p_exclude_hotlist boolean default false,
  p_require_phone boolean default false, p_exclude_replied boolean default false
) returns table(
  source text, leads bigint, calls bigint, avg_calls numeric, median_calls numeric,
  n0 bigint, n1 bigint, n2 bigint, n3_4 bigint, n5p bigint, connected bigint
) language sql stable security definer set search_path = public as $$
with leads as (
  select dd.id, dd.pipedrive_deal_id, coalesce(ds.name, 'Unknown') as source
  from crm_deals dd
  left join deal_sources ds on ds.id = dd.source_id
  left join crm_contacts c on c.id = dd.contact_id
  where coalesce(dd.pd_add_time, dd.created_at) >= p_from
    and coalesce(dd.pd_add_time, dd.created_at) < p_to
    and (p_owner_pd is null or dd.owner_pipedrive_id = p_owner_pd)
    and not (p_exclude_hotlist and ds.name ilike 'hot list import')
    and (not p_require_phone or coalesce(c.has_usable_phone, false))
    and (not p_exclude_replied or (
      not exists (
        select 1 from crm_activities a
        where a.type = 'email' and a.meta->>'direction' = 'inbound'
          and (a.deal_id = dd.id or (dd.contact_id is not null and a.contact_id = dd.contact_id))
      )
      and not exists (
        select 1 from sms_messages m
        where m.direction = 'incoming'
          and m.peer_phone in (
            select coalesce(p->>'e164', p->>'value') from jsonb_array_elements(coalesce(c.phones, '[]'::jsonb)) p
          )
      )
    ))
),
per_lead as (
  select l.id, l.source,
         count(ce.id) as calls,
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
