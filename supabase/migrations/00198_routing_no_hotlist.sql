-- Weighted routing (Kyle 12/4): Hot List Import deals are NEVER part of the
-- share calculation — many aren't real leads. Excluded by source AND title;
-- the Hot List engine itself stays on plain round-robin (lib/intake.ts).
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
    and dd.title not ilike 'Hot List Import%'   -- belt and braces: title prefix too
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

