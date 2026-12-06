-- Texts workspace Phase 2 (Kyle 12/5): scheduled sends, follow-up detection,
-- response-time metrics, cached AI reads for the admin view.

-- ── Scheduled texts: the rep picks a send time; a 5-minute cron delivers
-- through the rep's own Telnyx line with the usual bookkeeping.
create table if not exists sms_scheduled (
  id uuid primary key default gen_random_uuid(),
  user_email text not null,
  peer_phone text not null,
  body text,
  media jsonb,
  deal_id uuid,
  contact_id uuid,
  send_at timestamptz not null,
  status text not null default 'pending' check (status in ('pending', 'sent', 'cancelled', 'failed')),
  error text,
  sent_message_id text,
  created_at timestamptz not null default now(),
  sent_at timestamptz
);
create index if not exists idx_sms_scheduled_due on sms_scheduled (send_at) where status = 'pending';
create index if not exists idx_sms_scheduled_peer on sms_scheduled (peer_phone) where status = 'pending';
alter table sms_scheduled enable row level security;

-- ── Cached AI read per thread (written by /api/ai/text-assist) so the list
-- can show 🔥/🧊 and admins can filter by buying temperature.
create table if not exists sms_thread_ai (
  peer_phone text primary key,
  last_message_at timestamptz,
  summary text,
  intent text,
  temperature text,
  updated_at timestamptz not null default now()
);
alter table sms_thread_ai enable row level security;

-- ── Thread list gains: our last outbound (for "you promised" detection),
-- whether the latest inbound answered a campaign text, and the cached AI temperature.
drop function if exists public.sms_threads(int, text[]);
create or replace function public.sms_threads(p_limit int default 200, p_our_numbers text[] default null)
returns table(peer_phone text, last_at timestamptz, last_body text,
              last_direction text, awaiting_reply boolean, msg_count bigint, last_inbound_at timestamptz,
              last_out_body text, last_out_at timestamptz, campaign_reply boolean, ai_temperature text, ai_at timestamptz)
language sql stable as $$
  select t.peer_phone, t.sent_at, t.body, t.direction,
         (t.direction = 'incoming'), n.cnt, n.last_in,
         o.body, o.sent_at,
         (n.last_in is not null and exists (
            select 1 from campaign_sends s
            where s.channel = 'sms' and s.status = 'sent' and s.to_address = t.peer_phone
              and s.sent_at < n.last_in and n.last_in < s.sent_at + interval '72 hours')),
         ai.temperature, ai.last_message_at
  from (
    select distinct on (peer_phone) peer_phone, sent_at, body, direction
    from sms_messages
    where p_our_numbers is null or our_number = any(p_our_numbers)
    order by peer_phone, sent_at desc
  ) t
  join lateral (
    select count(*) cnt, max(m.sent_at) filter (where m.direction = 'incoming') last_in
    from sms_messages m
    where m.peer_phone = t.peer_phone
      and (p_our_numbers is null or m.our_number = any(p_our_numbers))
  ) n on true
  left join lateral (
    select m.body, m.sent_at from sms_messages m
    where m.peer_phone = t.peer_phone and m.direction = 'outgoing'
      and (p_our_numbers is null or m.our_number = any(p_our_numbers))
    order by m.sent_at desc limit 1
  ) o on true
  left join sms_thread_ai ai on ai.peer_phone = t.peer_phone
  order by t.sent_at desc
  limit p_limit
$$;

-- ── Response time: for each run of inbound texts (first customer message
-- after our last one), minutes until our first reply. Credited to the rep who
-- replied. Only runs that STARTED 8am–8pm Mountain count (overnight texts
-- aren't a rep's fault), and only replies within 7 days (a 3-week-later
-- "hey, still interested?" is a new conversation, not a slow reply).
create or replace function public.sms_response_times(p_days integer default 120)
returns table(week date, rep text, replies bigint, median_min numeric, p75_min numeric, within_15m bigint)
language sql stable security definer set search_path = public as $$
  with m as (
    select peer_phone, direction, sent_at,
           lag(direction) over (partition by peer_phone order by sent_at) as prev_dir
    from sms_messages
    where sent_at >= now() - make_interval(days => p_days + 7) and peer_phone is not null and direction is not null
  ),
  runs as (
    select peer_phone, sent_at as run_start from m
    where direction = 'incoming' and prev_dir is distinct from 'incoming'
  ),
  replies as (
    select r.peer_phone, r.run_start, o.sent_at as replied_at, o.rep_id,
           extract(epoch from o.sent_at - r.run_start) / 60 as mins
    from runs r
    join lateral (
      select sent_at, rep_id from sms_messages o
      where o.peer_phone = r.peer_phone and o.direction = 'outgoing' and o.sent_at > r.run_start
      order by o.sent_at limit 1
    ) o on true
    where o.sent_at >= now() - make_interval(days => p_days)
      and o.sent_at - r.run_start <= interval '7 days'
      and extract(hour from r.run_start at time zone 'America/Denver') between 8 and 19
  )
  select (date_trunc('week', replied_at at time zone 'America/Los_Angeles'))::date as week,
         coalesce(rp.name, 'Team') as rep,
         count(*) as replies,
         round((percentile_cont(0.5) within group (order by mins))::numeric, 1) as median_min,
         round((percentile_cont(0.75) within group (order by mins))::numeric, 1) as p75_min,
         count(*) filter (where mins <= 15) as within_15m
  from replies
  left join reps rp on rp.id = replies.rep_id
  group by 1, 2
  order by 1;
$$;

-- ── Deliver due scheduled texts every 5 minutes.
select cron.unschedule(jobid) from cron.job where jobname = 'sms-scheduled-5min';
select cron.schedule(
  'sms-scheduled-5min',
  '*/5 * * * *',
  $$select net.http_get(url := 'https://lpo-sales-engine.vercel.app/api/cron/sms-scheduled', headers := jsonb_build_object('Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name='cron_secret')), timeout_milliseconds := 55000)$$
);
