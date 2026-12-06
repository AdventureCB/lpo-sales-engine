-- Realtime "doorbell" for texts (Kyle 12/5: cut Vercel invocations from the
-- 4–5s pollers). Every sms_messages insert/status change broadcasts a tiny
-- ping on the private Realtime topic 'texts'; clients hear it and refetch
-- through the normal session-authorized API routes. No table is readable
-- from the browser — the anon key stays auth-only and no public table gets a
-- policy. The one policy lives on realtime.messages (Realtime's own table)
-- and only lets signed-in staff RECEIVE broadcasts on that topic.
--
-- The trigger swallows its own errors: a Realtime hiccup can never block a
-- message from being stored.

create or replace function public.sms_messages_ping()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  begin
    perform realtime.send(
      jsonb_build_object('phone', new.peer_phone, 'dir', new.direction, 'our', new.our_number, 'at', new.sent_at, 'status', new.status),
      'sms', 'texts', true
    );
  exception when others then
    null; -- never let the doorbell break the door
  end;
  return new;
end;
$$;

drop trigger if exists sms_messages_ping on sms_messages;
create trigger sms_messages_ping
  after insert or update of status on sms_messages
  for each row execute function public.sms_messages_ping();

-- Scheduled-send changes ping too (cancel from another tab, cron delivery → failed).
drop trigger if exists sms_scheduled_ping on sms_scheduled;
create or replace function public.sms_scheduled_ping()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  begin
    perform realtime.send(jsonb_build_object('phone', new.peer_phone, 'dir', 'scheduled', 'status', new.status), 'sms', 'texts', true);
  exception when others then null;
  end;
  return new;
end;
$$;
create trigger sms_scheduled_ping
  after insert or update of status on sms_scheduled
  for each row execute function public.sms_scheduled_ping();

-- Signed-in staff may receive broadcasts on the 'texts' topic (and nothing else).
drop policy if exists "staff receive texts pings" on realtime.messages;
create policy "staff receive texts pings" on realtime.messages
  for select to authenticated
  using (realtime.topic() = 'texts' and realtime.messages.extension = 'broadcast');
