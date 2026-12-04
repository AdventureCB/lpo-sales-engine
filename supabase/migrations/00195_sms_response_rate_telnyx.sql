-- Scoreboard text metrics (Kyle 12/4): message_events is the Quo-era metrics
-- table and stopped filling when texting moved to Telnyx, so "Texts sent /
-- received" read zero and the response-rate chart froze on Parker's last
-- weeks. Both now read sms_messages (every provider). Response rate = share
-- of a rep's outbound texts that got ANY inbound from the same number within
-- 48h; campaign auto-sends are included (they're texts the customer got).
create or replace function public.sms_response_rate(p_days integer default 120)
returns table(week date, rep text, outbound bigint, replied bigint)
language sql stable security definer set search_path = public as $$
  select (date_trunc('week', m.sent_at at time zone 'America/Los_Angeles'))::date as week,
         coalesce(r.name, 'Team') as rep,
         count(*) as outbound,
         count(*) filter (where exists (
           select 1 from sms_messages i
           where i.direction = 'incoming'
             and i.peer_phone = m.peer_phone
             and i.sent_at > m.sent_at
             and i.sent_at <= m.sent_at + interval '48 hours'
         )) as replied
  from sms_messages m
  left join reps r on r.id = m.rep_id
  where m.direction = 'outgoing'
    and m.peer_phone is not null
    and m.sent_at >= now() - make_interval(days => p_days)
  group by 1, 2
  order by 1;
$$;
