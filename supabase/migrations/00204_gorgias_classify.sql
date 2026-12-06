-- Gorgias follow-up (12/5 backfill lesson): the 30-day backfill turned 27
-- unknown senders into deals and ~24 were vendors, newsletters, phishing and
-- system notifications. Unmatched customer-initiated tickets are now
-- classified (cheap rules, then Haiku) and only a real customer inquiry
-- becomes a deal. Backfilled tickets never create deals.
alter table gorgias_tickets add column if not exists ai_class text;      -- customer_inquiry | existing_customer_support | vendor_solicitation | automated_notification | spam | internal | other
alter table gorgias_tickets add column if not exists ai_reason text;
create index if not exists idx_gorgias_tickets_class on gorgias_tickets (ai_class);

-- Route team@ leads like the website forms: same rep pool, same default stage, owner notified.
update intake_sources g
set config = g.config
  || jsonb_build_object('owner_pool', w.config->'owner_pool', 'crm_stage_id', w.config->>'crm_stage_id', 'notify_owner', true),
    updated_at = now()
from intake_sources w
where g.adapter = 'gorgias' and w.adapter = 'web_form' and w.label = 'Demo Request';
