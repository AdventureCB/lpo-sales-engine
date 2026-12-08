-- Camper vs small-purchase revenue, classified at the ORDER level (Kyle 12/8:
-- "55% camper is very low"). A camper sale is the whole order that carries a
-- camper line or nets ≥ $5,000 — options and accessories bought with it
-- included — plus any further order the same customer places within 45 days
-- of it (the add-on orders). Everything else is a standalone small purchase
-- (single accessories, merch, the heater launch). Net of discounts & refunds;
-- test/cancelled orders excluded.
drop function if exists public.forecast_revenue_split(timestamptz, timestamptz);
create or replace function public.forecast_revenue_split(p_from timestamptz, p_to timestamptz)
returns table(m text, camper_net bigint, deposit_net bigint, other_net bigint, total_net bigint, camper_orders int, small_orders int)
language sql stable security definer set search_path = public as $$
  with o as (
    select o.id, lower(o.customer_email) as em, o.created_at,
           to_char(date_trunc('month', o.created_at at time zone 'America/Los_Angeles'), 'YYYY-MM') as m,
           coalesce((select sum(l.gross_cents - l.discount_cents - l.refund_cents) from shop_order_lines l where l.order_id = o.id), 0) as net,
           exists (select 1 from shop_order_lines l where l.order_id = o.id and l.title ilike '%camper%') as has_camper
    from shop_orders o
    where o.test = false and o.cancelled_at is null
      and o.created_at >= p_from - interval '45 days' and o.created_at < p_to + interval '45 days'
  ),
  anchors as (select em, created_at from o where has_camper or net >= 500000),
  cls as (
    select o.*,
           case when o.has_camper or o.net >= 500000 then 'camper'
                when exists (select 1 from anchors a where a.em = o.em and abs(extract(epoch from (a.created_at - o.created_at))) <= 45 * 86400) then 'camper'
                else 'small' end as kind
    from o
    where o.created_at >= p_from and o.created_at < p_to
  )
  select m,
         coalesce(sum(net) filter (where kind = 'camper'), 0)::bigint as camper_net,
         0::bigint as deposit_net,
         coalesce(sum(net) filter (where kind = 'small'), 0)::bigint as other_net,
         coalesce(sum(net), 0)::bigint as total_net,
         count(*) filter (where kind = 'camper')::int as camper_orders,
         count(*) filter (where kind = 'small')::int as small_orders
  from cls group by m order by m
$$;
