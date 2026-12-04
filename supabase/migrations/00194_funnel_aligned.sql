-- Funnel cards aligned with "Lead handling by source" (Kyle 12/4):
--   attempt = outbound call OR a manual rep text/email (campaign auto-sends excluded)
--   contact = connected call OR the customer wrote back by text/email
-- Scope stays OPEN deals only (9/23) — that is the one intentional difference
-- from the handling report. lead_handling_report gains p_status
-- ('all' | 'open' | 'closed') for the won/lost section.
drop function if exists public.lead_handling_report(timestamptz, timestamptz, bigint, boolean);

create or replace function public.lead_contact_funnel(p_days integer, p_exclude_hotlist boolean default false)
returns jsonb
language sql
stable
as $$
with attempts as (
  select crm_id, min(first_at) as first_at from (
    select coalesce(ce.crm_deal_id, d2.id) as crm_id, min(ce.started_at) as first_at
    from call_events ce
    left join crm_deals d2 on ce.deal_id is not null and d2.pipedrive_deal_id = ce.deal_id
    where ce.direction = 'outgoing'
    group by 1
    union all
    select a.deal_id, min(a.occurred_at)
    from crm_activities a
    where a.actor like '%@%' and a.due_at is null
      and (a.type = 'call'
           or (a.type = 'sms' and coalesce(a.meta->>'direction', 'outbound') <> 'inbound' and a.meta->>'campaign_send_id' is null)
           or (a.type = 'email' and coalesce(a.meta->>'direction', 'outbound') = 'outbound' and a.meta->>'campaign_send_id' is null))
    group by 1
  ) u
  where crm_id is not null
  group by crm_id
),
contacts as (
  select crm_id, min(first_at) as first_at from (
    select coalesce(ce.crm_deal_id, d2.id) as crm_id, min(ce.started_at) as first_at
    from call_events ce
    left join crm_deals d2 on ce.deal_id is not null and d2.pipedrive_deal_id = ce.deal_id
    where ce.disposition = 'connected'
       or (ce.classification = 'conversation' and (ce.disposition is null or ce.disposition = 'connected'))
    group by 1
    union all
    select dd.id, min(m.sent_at)
    from crm_deals dd
    join crm_contacts c on c.id = dd.contact_id
    cross join lateral jsonb_array_elements(coalesce(c.phones, '[]'::jsonb)) p
    join sms_messages m on m.direction = 'incoming' and m.peer_phone = coalesce(p->>'e164', p->>'value')
    where dd.status = 'open'
    group by 1
    union all
    select dd.id, min(a.occurred_at)
    from crm_deals dd
    join crm_activities a on a.contact_id = dd.contact_id and a.type = 'email' and a.meta->>'direction' = 'inbound'
    where dd.status = 'open'
    group by 1
  ) u where crm_id is not null group by crm_id
),
d as (
  select dd.id,
         coalesce(dd.pd_add_time, dd.created_at) as created_at,
         a.first_at as attempt_at,
         c.first_at as contact_at
  from crm_deals dd
  left join attempts a on a.crm_id = dd.id
  left join contacts c on c.crm_id = dd.id
  where dd.status = 'open' -- open deals only (Kyle 9/23): won/lost never count
    and not (p_exclude_hotlist and dd.source_id in (select id from deal_sources where name ilike 'hot list import'))
),
rng as (
  select * from d where created_at >= now() - make_interval(days => p_days)
)
select jsonb_build_object(
  'total_leads', (select count(*) from d),
  'total_contacted', (select count(*) from d where contact_at is not null),
  'new_leads', (select count(*) from rng),
  'new_attempted', (select count(*) from rng where attempt_at is not null),
  'new_contacted', (select count(*) from rng where contact_at is not null),
  'avg_hours_first_attempt', (
    select round((avg(extract(epoch from (attempt_at - created_at)) / 3600.0))::numeric, 1)
    from rng where attempt_at is not null and attempt_at > created_at
  ),
  'avg_hours_first_contact', (
    select round((avg(extract(epoch from (contact_at - created_at)) / 3600.0))::numeric, 1)
    from rng where contact_at is not null and contact_at > created_at
  )
);
$$;

-- Drill-down behind the Ad ROI "Lead contact funnel" cards (Kyle 9/23): the
-- deals themselves, with first-attempt / first-contact timestamps, using the
-- SAME attempt/contact definitions as lead_contact_funnel() so the list
-- reconciles with the card numbers. p_scope 'all' = all-time leads,
-- 'new' = leads created in the last p_days.

create or replace function public.lead_contact_funnel_deals(
  p_days integer,
  p_exclude_hotlist boolean default false,
  p_scope text default 'new',
  p_limit integer default 3000
)
returns table (
  id uuid, title text, created_at timestamptz, status text, stage text, source text, owner text,
  contact_name text, has_phone boolean, attempt_at timestamptz, contact_at timestamptz
)
language sql
stable
as $$
with attempts as (
  select crm_id, min(first_at) as first_at from (
    select coalesce(ce.crm_deal_id, d2.id) as crm_id, min(ce.started_at) as first_at
    from call_events ce
    left join crm_deals d2 on ce.deal_id is not null and d2.pipedrive_deal_id = ce.deal_id
    where ce.direction = 'outgoing'
    group by 1
    union all
    select a.deal_id, min(a.occurred_at)
    from crm_activities a
    where a.actor like '%@%' and a.due_at is null
      and (a.type = 'call'
           or (a.type = 'sms' and coalesce(a.meta->>'direction', 'outbound') <> 'inbound' and a.meta->>'campaign_send_id' is null)
           or (a.type = 'email' and coalesce(a.meta->>'direction', 'outbound') = 'outbound' and a.meta->>'campaign_send_id' is null))
    group by 1
  ) u
  where crm_id is not null
  group by crm_id
),
contacts as (
  select crm_id, min(first_at) as first_at from (
    select coalesce(ce.crm_deal_id, d2.id) as crm_id, min(ce.started_at) as first_at
    from call_events ce
    left join crm_deals d2 on ce.deal_id is not null and d2.pipedrive_deal_id = ce.deal_id
    where ce.disposition = 'connected'
       or (ce.classification = 'conversation' and (ce.disposition is null or ce.disposition = 'connected'))
    group by 1
    union all
    select dd.id, min(m.sent_at)
    from crm_deals dd
    join crm_contacts c on c.id = dd.contact_id
    cross join lateral jsonb_array_elements(coalesce(c.phones, '[]'::jsonb)) p
    join sms_messages m on m.direction = 'incoming' and m.peer_phone = coalesce(p->>'e164', p->>'value')
    where dd.status = 'open'
    group by 1
    union all
    select dd.id, min(a.occurred_at)
    from crm_deals dd
    join crm_activities a on a.contact_id = dd.contact_id and a.type = 'email' and a.meta->>'direction' = 'inbound'
    where dd.status = 'open'
    group by 1
  ) u where crm_id is not null group by crm_id
),
d as (
  select dd.id, dd.title, coalesce(dd.pd_add_time, dd.created_at) as created_at, dd.status, dd.stage_id, dd.source_id,
         dd.owner_pipedrive_id, dd.owner_email, dd.contact_id,
         a.first_at as attempt_at, c.first_at as contact_at
  from crm_deals dd
  left join attempts a on a.crm_id = dd.id
  left join contacts c on c.crm_id = dd.id
  where dd.status = 'open' -- open deals only (Kyle 9/23): won/lost never count
    and not (p_exclude_hotlist and dd.source_id in (select id from deal_sources where name ilike 'hot list import'))
)
select d.id, d.title, d.created_at, d.status, s.name as stage, ds.name as source,
       coalesce(r.name, d.owner_email) as owner, cc.name as contact_name,
       exists (
         select 1 from jsonb_array_elements(coalesce(cc.phones, '[]'::jsonb)) p
         where coalesce((p->>'bad')::boolean, false) = false
       ) as has_phone,
       d.attempt_at, d.contact_at
from d
left join crm_stages s on s.id = d.stage_id
left join deal_sources ds on ds.id = d.source_id
left join reps r on r.pipedrive_user_id = d.owner_pipedrive_id
left join crm_contacts cc on cc.id = d.contact_id
where (p_scope = 'all' or d.created_at >= now() - make_interval(days => p_days))
order by d.created_at desc
limit p_limit
$$;


create or replace function public.lead_handling_report(
  p_from timestamptz, p_to timestamptz, p_owner_pd bigint default null, p_exclude_hotlist boolean default false, p_status text default 'all'
) returns jsonb language sql stable security definer set search_path = public as $$
with leads as (
  select dd.id, dd.contact_id, dd.owner_pipedrive_id, dd.status,
         coalesce(dd.pd_add_time, dd.created_at) as created_at,
         coalesce(ds.name, 'Unknown') as source
  from crm_deals dd
  left join deal_sources ds on ds.id = dd.source_id
  where coalesce(dd.pd_add_time, dd.created_at) >= p_from
    and coalesce(dd.pd_add_time, dd.created_at) < p_to
    and (p_owner_pd is null or dd.owner_pipedrive_id = p_owner_pd)
    and (p_status = 'all' or (p_status = 'open' and dd.status = 'open') or (p_status = 'closed' and dd.status in ('won', 'lost')))
    and not (p_exclude_hotlist and ds.name ilike 'hot list import')
),
attempts as (
  select crm_id, min(first_at) as first_at from (
    select coalesce(ce.crm_deal_id, d2.id) as crm_id, min(ce.started_at) as first_at
    from call_events ce
    left join crm_deals d2 on ce.deal_id is not null and d2.pipedrive_deal_id = ce.deal_id
    where ce.direction = 'outgoing' group by 1
    union all
    select a.deal_id, min(a.occurred_at)
    from crm_activities a
    where a.actor like '%@%' and a.due_at is null
      and (a.type = 'call'
           or (a.type = 'sms' and coalesce(a.meta->>'direction', 'outbound') <> 'inbound' and a.meta->>'campaign_send_id' is null)
           or (a.type = 'email' and coalesce(a.meta->>'direction', 'outbound') = 'outbound' and a.meta->>'campaign_send_id' is null))
    group by 1
  ) u where crm_id is not null group by crm_id
),
contacts as (
  select crm_id, min(first_at) as first_at from (
    select coalesce(ce.crm_deal_id, d2.id) as crm_id, min(ce.started_at) as first_at
    from call_events ce
    left join crm_deals d2 on ce.deal_id is not null and d2.pipedrive_deal_id = ce.deal_id
    where ce.disposition = 'connected'
       or (ce.classification = 'conversation' and (ce.disposition is null or ce.disposition = 'connected'))
    group by 1
    union all
    -- Customer wrote back (texts are on the contact via phone; emails on the contact).
    select l.id, min(m.sent_at)
    from leads l
    join crm_contacts c on c.id = l.contact_id
    cross join lateral jsonb_array_elements(coalesce(c.phones, '[]'::jsonb)) p
    join sms_messages m on m.direction = 'incoming' and m.peer_phone = coalesce(p->>'e164', p->>'value')
    group by 1
    union all
    select l.id, min(a.occurred_at)
    from leads l
    join crm_activities a on a.contact_id = l.contact_id and a.type = 'email' and a.meta->>'direction' = 'inbound'
    group by 1
  ) u where crm_id is not null group by crm_id
),
d as (
  select l.*, a.first_at as attempt_at, c.first_at as contact_at
  from leads l
  left join attempts a on a.crm_id = l.id
  left join contacts c on c.crm_id = l.id
),
by_source as (
  select source,
         count(*) as leads,
         count(*) filter (where attempt_at is not null) as attempted,
         count(*) filter (where contact_at is not null) as contacted,
         count(*) filter (where attempt_at is null) as unattempted,
         round((avg(extract(epoch from (attempt_at - created_at)) / 3600.0) filter (where attempt_at is not null and attempt_at > created_at))::numeric, 1) as avg_hours_first_attempt,
         round((percentile_cont(0.5) within group (order by extract(epoch from (attempt_at - created_at)) / 3600.0) filter (where attempt_at is not null and attempt_at > created_at))::numeric, 1) as median_hours_first_attempt
  from d group by source
)
select jsonb_build_object(
  'totals', (select jsonb_build_object(
      'leads', count(*), 'attempted', count(*) filter (where attempt_at is not null),
      'contacted', count(*) filter (where contact_at is not null), 'unattempted', count(*) filter (where attempt_at is null),
      'avgHoursFirstAttempt', round((avg(extract(epoch from (attempt_at - created_at)) / 3600.0) filter (where attempt_at is not null and attempt_at > created_at))::numeric, 1),
      'medianHoursFirstAttempt', round((percentile_cont(0.5) within group (order by extract(epoch from (attempt_at - created_at)) / 3600.0) filter (where attempt_at is not null and attempt_at > created_at))::numeric, 1)
    ) from d),
  'sources', (select coalesce(jsonb_agg(jsonb_build_object(
      'source', source, 'leads', leads, 'attempted', attempted, 'contacted', contacted, 'unattempted', unattempted,
      'avgHoursFirstAttempt', avg_hours_first_attempt, 'medianHoursFirstAttempt', median_hours_first_attempt
    ) order by leads desc, source), '[]'::jsonb) from by_source),
  'unattemptedDeals', (select coalesce(jsonb_agg(jsonb_build_object('id', dd.id, 'title', dd.title, 'source', d.source, 'createdAt', d.created_at, 'owner', r.name, 'status', d.status) order by d.created_at desc), '[]'::jsonb)
      from d join crm_deals dd on dd.id = d.id left join reps r on r.pipedrive_user_id = d.owner_pipedrive_id
      where d.attempt_at is null and (p_status = 'closed' or d.status = 'open'))
);
$$;
