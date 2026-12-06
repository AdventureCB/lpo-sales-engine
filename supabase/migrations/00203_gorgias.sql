-- Gorgias (team@ email) inside the Sales Engine — Phase 1 (Kyle 12/5).
-- Mirror of tickets + messages, webhook log, settings, per-rep API keys in
-- Vault, and a 'gorgias' intake engine so unmatched senders become routed
-- deals. See docs/gorgias-integration.md.

create table if not exists gorgias_tickets (
  id bigint primary key,                       -- Gorgias ticket id
  subject text,
  status text,                                 -- open | closed
  channel text,
  via text,
  priority text,
  customer_id bigint,
  customer_email text,
  customer_name text,
  assignee_email text,
  assignee_name text,
  tags text[] not null default '{}',
  external_id text,
  messages_count int,
  excerpt text,                                -- last message, first 200 chars
  last_message_at timestamptz,
  last_received_at timestamptz,                -- last customer message
  last_sent_at timestamptz,                    -- last agent message
  created_at timestamptz,
  updated_at timestamptz,
  closed_at timestamptz,
  contact_id uuid references crm_contacts (id) on delete set null,
  deal_id uuid references crm_deals (id) on delete set null,
  match_kind text,                             -- contact | existing_customer | intake | internal | none
  trashed boolean not null default false,
  raw jsonb,
  synced_at timestamptz not null default now()
);
create index if not exists idx_gorgias_tickets_status on gorgias_tickets (status, last_message_at desc);
create index if not exists idx_gorgias_tickets_deal on gorgias_tickets (deal_id);
create index if not exists idx_gorgias_tickets_contact on gorgias_tickets (contact_id);
create index if not exists idx_gorgias_tickets_email on gorgias_tickets (lower(customer_email));
alter table gorgias_tickets enable row level security;

create table if not exists gorgias_messages (
  id bigint primary key,                       -- Gorgias message id
  ticket_id bigint not null references gorgias_tickets (id) on delete cascade,
  from_agent boolean not null default false,
  public boolean not null default true,
  channel text,
  via text,
  sender_email text,
  sender_name text,
  sender_user_email text,                      -- agent login when from_agent (attribution)
  receiver_email text,
  subject text,
  body_text text,
  body_html text,
  attachments jsonb,
  source jsonb,
  created_at timestamptz,
  sent_at timestamptz,
  failed_at timestamptz,
  activity_id uuid references crm_activities (id) on delete set null,
  synced_at timestamptz not null default now()
);
create index if not exists idx_gorgias_messages_ticket on gorgias_messages (ticket_id, created_at);
alter table gorgias_messages enable row level security;

create table if not exists gorgias_webhook_log (
  id uuid primary key default gen_random_uuid(),
  received_at timestamptz not null default now(),
  event text,
  ticket_id bigint,
  payload jsonb,
  processed_at timestamptz,
  error text
);
create index if not exists idx_gorgias_webhook_log_at on gorgias_webhook_log (received_at desc);
alter table gorgias_webhook_log enable row level security;

create table if not exists gorgias_settings (
  id boolean primary key default true check (id),
  domain text not null default 'lonepeakoverland.gorgias.com',
  mailboxes jsonb not null default '[]'::jsonb,          -- [{integration_id, address, name}] discovered at setup
  reply_integration_id bigint,                           -- the mailbox replies go out from (team@)
  reply_from_address text,
  http_integration_ids jsonb not null default '[]'::jsonb,
  setup_at timestamptz,
  last_reconcile_at timestamptz,
  updated_at timestamptz not null default now()
);
alter table gorgias_settings enable row level security;
insert into gorgias_settings (id) values (true) on conflict (id) do nothing;

-- ── Per-rep API keys live in Vault (never in a plain table). Service-role-only
-- RPCs; execute revoked from anon/authenticated so PostgREST callers with the
-- anon key can't touch them.
create or replace function public.rep_secret_set(p_name text, p_value text)
returns void language plpgsql security definer set search_path = public, vault as $$
declare v_id uuid;
begin
  select id into v_id from vault.secrets where name = p_name;
  if v_id is null then perform vault.create_secret(p_value, p_name);
  else perform vault.update_secret(v_id, p_value);
  end if;
end;
$$;
create or replace function public.rep_secret_get(p_name text)
returns text language sql security definer set search_path = public, vault as $$
  select decrypted_secret from vault.decrypted_secrets where name = p_name limit 1;
$$;
create or replace function public.rep_secret_delete(p_name text)
returns void language sql security definer set search_path = public, vault as $$
  delete from vault.secrets where name = p_name;
$$;
revoke all on function public.rep_secret_set(text, text) from public, anon, authenticated;
revoke all on function public.rep_secret_get(text) from public, anon, authenticated;
revoke all on function public.rep_secret_delete(text) from public, anon, authenticated;

-- ── Intake engine: unmatched team@ senders become deals, routed like any lead.
alter table intake_sources drop constraint if exists intake_sources_adapter_check;
alter table intake_sources add constraint intake_sources_adapter_check
  check (adapter = any (array[
    'shopify_abandoned_checkout','typeform','klaviyo_metric','klaviyo_list',
    'klaviyo_segment','webhook','hotlist_recovery','booking','trailhub_raffle','web_form','trailhub_interest','ops_quote','gorgias'
  ]));
insert into intake_sources (label, adapter, enabled, config)
select 'team@ Email', 'gorgias', true, jsonb_build_object(
  'source_name', 'team@ Email',
  'title_template', 'Email - {name}',
  'on_existing_open', 'note',
  'on_existing_closed', 'reopen_assign',
  'never_reopen_won', true,
  'reopen_min_days_lost', 14,
  'write_pipedrive', false,
  'notify_owner', true
)
where not exists (select 1 from intake_sources where adapter = 'gorgias');
insert into deal_sources (name) values ('team@ Email') on conflict (name) do nothing;
insert into deal_sources (name) values ('Existing customer') on conflict (name) do nothing;

-- ── Hourly reconcile (webhooks don't retry on errors; this is the safety net).
select cron.unschedule(jobid) from cron.job where jobname = 'gorgias-reconcile-hourly';
select cron.schedule(
  'gorgias-reconcile-hourly',
  '17 * * * *',
  $$select net.http_get(url := 'https://lpo-sales-engine.vercel.app/api/cron/gorgias-reconcile', headers := jsonb_build_object('Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name='cron_secret')), timeout_milliseconds := 115000)$$
);
