-- lead_handling_report, scoped (Kyle 12/4: slow on the Scoreboard). The
-- attempt/contact CTEs scanned every call and activity in history and only
-- then joined the leads in range; now they start from the leads. Same
-- definitions, same output. Plus an index for the inbound-email join.
create index if not exists idx_crm_activities_contact_type on crm_activities (contact_id, type) where contact_id is not null;
drop function if exists public.lead_handling_report(timestamptz, timestamptz, bigint, boolean, text);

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
lead_pd as (
  select l.id, dd.pipedrive_deal_id from leads l join crm_deals dd on dd.id = l.id
),
attempts as (
  select crm_id, min(first_at) as first_at from (
    select l.id as crm_id, min(ce.started_at) as first_at
    from lead_pd l
    join call_events ce on ce.direction = 'outgoing'
      and (ce.crm_deal_id = l.id or (l.pipedrive_deal_id is not null and ce.deal_id = l.pipedrive_deal_id))
    group by 1
    union all
    select a.deal_id, min(a.occurred_at)
    from crm_activities a
    join leads l on l.id = a.deal_id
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
    from lead_pd l
    join call_events ce on (ce.crm_deal_id = l.id or (l.pipedrive_deal_id is not null and ce.deal_id = l.pipedrive_deal_id))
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
