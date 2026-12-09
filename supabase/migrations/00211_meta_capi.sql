-- Meta Conversions API — CRM funnel events (Kyle 12/9). The Sales Engine
-- reports each lead's progress to Meta's dataset 480114723872013 so Meta can
-- optimise for leads that actually buy ("Conversion Leads"). Events are
-- derived from the CRM, deduped by event_id, and sent by a 15-minute cron.
create table if not exists meta_capi_events (
  event_id text primary key,                -- "<event>:<deal id>"
  event_name text not null,                 -- Lead | Contacted | Deposit | Purchase | Lost
  deal_id uuid,
  contact_id uuid,
  event_time timestamptz not null,
  value_cents bigint,
  match_keys text[] not null default '{}',  -- which user_data keys we could supply (em, ph, fn, ln, fbc, external_id…)
  status text not null default 'pending',   -- pending | sent | failed | skipped
  response jsonb,
  attempts int not null default 0,
  sent_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists idx_meta_capi_status on meta_capi_events (status, event_time);
create index if not exists idx_meta_capi_deal on meta_capi_events (deal_id);
alter table meta_capi_events enable row level security;

-- Funnel transitions since p_since for qualifying leads (hot-list imports and
-- pre-existing customers are not Meta leads). One row per (deal, event).
create or replace function public.capi_funnel_events(p_since timestamptz)
returns table(deal_id uuid, contact_id uuid, event text, at timestamptz, value_cents bigint)
language sql stable security definer set search_path = public as $$
  with d as (
    select d.id, d.contact_id, d.status, coalesce(d.pd_add_time, d.created_at) as created,
           coalesce(d.sold_at, d.won_at) as sold, d.lost_at, d.value_cents, d.stage_id, d.stage_changed_at
    from crm_deals d
    left join deal_sources ds on ds.id = d.source_id
    where d.contact_id is not null
      and coalesce(d.pd_add_time, d.created_at) >= now() - interval '240 days'
      and coalesce(ds.name, '') not ilike '%hot list%'
      and d.title not ilike 'Hot List Import%'
      and coalesce(ds.name, '') <> 'Existing customer'
  ),
  dep_stages as (select id from crm_stages where name ilike 'Deposit Placed' or name ilike 'Confirmation Scheduled'),
  contacted as (
    select d.id, min(x.at) as at from d
    join lateral (
      select ce.answered_at as at from call_events ce where ce.crm_deal_id = d.id and ce.answered_at is not null and ce.answered_at >= d.created
      union all
      select m.sent_at from crm_contacts c, jsonb_array_elements(coalesce(c.phones, '[]'::jsonb)) p
        join sms_messages m on m.direction = 'incoming' and m.peer_phone = coalesce(p->>'e164', p->>'value')
        where c.id = d.contact_id and m.sent_at >= d.created
      union all
      select a.occurred_at from crm_activities a where a.deal_id = d.id and a.type = 'email' and a.meta->>'direction' = 'inbound' and a.occurred_at >= d.created
    ) x on true
    group by d.id
  )
  select d.id, d.contact_id, 'Lead', d.created, null::bigint from d where d.created >= p_since
  union all
  select d.id, d.contact_id, 'Contacted', c.at, null::bigint from d join contacted c on c.id = d.id where c.at >= p_since
  union all
  select d.id, d.contact_id, 'Deposit', d.stage_changed_at, d.value_cents from d
    where d.stage_id in (select id from dep_stages) and d.stage_changed_at >= p_since and d.status <> 'lost'
  union all
  select d.id, d.contact_id, 'Purchase', d.sold, d.value_cents from d where d.status = 'won' and d.sold >= p_since
  union all
  select d.id, d.contact_id, 'Lost', d.lost_at, null::bigint from d where d.status = 'lost' and d.lost_at >= p_since
$$;

select cron.unschedule(jobid) from cron.job where jobname = 'meta-capi-15min';
select cron.schedule(
  'meta-capi-15min',
  '*/15 * * * *',
  $$select net.http_get(url := 'https://lpo-sales-engine.vercel.app/api/cron/meta-capi', headers := jsonb_build_object('Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name='cron_secret')), timeout_milliseconds := 115000)$$
);
