-- Sale date (Kyle 12/8): December showed 20 units but 14 were real — deals get
-- marked Confirmed days or weeks after the customer actually bought, so won_at
-- (the click) lands sales in the wrong month. sold_at is the date of the sale:
-- the contact's first paid Shopify order ≥ $5,000 (the camper/build order, not
-- the $500 deposit) when one exists, else the date the rep picks on Confirm,
-- else won_at. Reporting (Rep KPIs, Scoreboard confirmations) reads
-- coalesce(sold_at, won_at).
alter table crm_deals add column if not exists sold_at timestamptz;
alter table crm_deals add column if not exists sold_source text; -- shopify | manual | won_at
create index if not exists idx_crm_deals_sold on crm_deals (status, sold_at);

-- First qualifying Shopify order for a contact's email(s) in a window.
create or replace function public.shopify_sale_for_contact(p_contact_id uuid, p_before timestamptz default now(), p_lookback_days int default 180, p_min_cents int default 500000)
returns table(order_id bigint, order_name text, created_at timestamptz, total_cents int, customer_email text)
language sql stable security definer set search_path = public as $$
  select so.id, so.name, so.created_at, so.total_cents, so.customer_email
  from crm_contacts c, jsonb_array_elements(coalesce(c.emails, '[]'::jsonb)) e
  join shop_orders so on lower(so.customer_email) = lower(e->>'value')
  where c.id = p_contact_id
    and so.test = false and so.cancelled_at is null
    and so.total_cents >= p_min_cents
    and so.created_at between p_before - make_interval(days => p_lookback_days) and p_before + interval '7 days'
  order by so.created_at
  limit 1
$$;

-- Backfill: every won deal without a sold_at gets the Shopify date when one
-- matches, else its won_at. Returns how many changed month.
create or replace function public.backfill_sold_at(p_dry boolean default true)
returns table(deals int, matched int, moved_month int)
language plpgsql security definer set search_path = public as $$
declare r record; v_deals int := 0; v_matched int := 0; v_moved int := 0;
begin
  for r in select d.id, d.contact_id, d.won_at from crm_deals d where d.status = 'won' and d.won_at is not null and d.sold_at is null loop
    v_deals := v_deals + 1;
    declare s record;
    begin
      select * into s from shopify_sale_for_contact(r.contact_id, r.won_at) limit 1;
      if s.created_at is not null then
        v_matched := v_matched + 1;
        if to_char(s.created_at at time zone 'America/Los_Angeles', 'YYYY-MM') <> to_char(r.won_at at time zone 'America/Los_Angeles', 'YYYY-MM') then v_moved := v_moved + 1; end if;
        if not p_dry then update crm_deals set sold_at = s.created_at, sold_source = 'shopify' where id = r.id; end if;
      elsif not p_dry then
        update crm_deals set sold_at = r.won_at, sold_source = 'won_at' where id = r.id;
      end if;
    end;
  end loop;
  return query select v_deals, v_matched, v_moved;
end;
$$;
