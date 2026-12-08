-- Company goals → unit plan → rep targets → leads / spend / forecast (Kyle 12/8).
-- One row per month. Null inputs fall back to inferred defaults at read time
-- (camper share of revenue, average camper sale, non-rep share), so a month
-- is usable before anyone types a number.
create table if not exists company_goals (
  month date primary key,                      -- first of month
  revenue_goal_cents bigint,                   -- green line on the Revenue page (net)
  revenue_min_cents bigint,                    -- yellow line (normalized)
  camper_share numeric,                        -- 0..1 of revenue that is camper orders (null → inferred)
  avg_price_cents integer,                     -- average camper sale (null → inferred)
  decentralized_pct numeric not null default 0, -- 0..1 of camper units sold by ambassadors / installers
  no_touch_pct numeric not null default 0,      -- 0..1 of camper units sold with no sales touch
  rep_units jsonb not null default '{}'::jsonb, -- { rep_id: units }
  goal_source text,                            -- 'revenue_page' | 'manual'
  notes text,
  updated_by text,
  updated_at timestamptz not null default now()
);
alter table company_goals enable row level security;

-- Net revenue split per PT month: camper orders vs camper deposits vs everything
-- else (line-level, net of discounts and refunds; test/cancelled orders out).
create or replace function public.forecast_revenue_split(p_from timestamptz, p_to timestamptz)
returns table(m text, camper_net bigint, deposit_net bigint, other_net bigint, total_net bigint)
language sql stable security definer set search_path = public as $$
  select to_char(date_trunc('month', o.created_at at time zone 'America/Los_Angeles'), 'YYYY-MM') as m,
         coalesce(sum(l.gross_cents - l.discount_cents - l.refund_cents) filter (where l.title ilike '%camper%' and l.title not ilike '%deposit%'), 0)::bigint,
         coalesce(sum(l.gross_cents - l.discount_cents - l.refund_cents) filter (where l.title ilike '%camper%' and l.title ilike '%deposit%'), 0)::bigint,
         coalesce(sum(l.gross_cents - l.discount_cents - l.refund_cents) filter (where l.title not ilike '%camper%'), 0)::bigint,
         coalesce(sum(l.gross_cents - l.discount_cents - l.refund_cents), 0)::bigint
  from shop_orders o join shop_order_lines l on l.order_id = o.id
  where o.test = false and o.cancelled_at is null and o.created_at >= p_from and o.created_at < p_to
  group by 1 order by 1
$$;
