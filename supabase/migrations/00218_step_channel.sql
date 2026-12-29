-- Per-step channel (Kyle 12/29): "step 1 sends a text, then follow up with
-- an email". NULL = the campaign's channel (existing behaviour). The
-- campaign-level channel stays the default and the "one active campaign per
-- deal per channel" gate.
alter table campaign_steps add column if not exists channel text
  check (channel is null or channel in ('email', 'sms'));
