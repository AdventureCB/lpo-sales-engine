-- AI spend this calendar month (UTC), in cents — one aggregate instead of
-- paging ~5k ai_usage rows. Read by the budget flag in the admin bell and by
-- the AI settings page. The budget is advisory from 12/28 (Kyle: "I don't want
-- it to enforce, just flag admin when over budget").
create or replace function public.ai_month_to_date_cents()
returns numeric language sql stable security definer set search_path = public as $$
  select coalesce(sum(cost_cents), 0)::numeric from ai_usage where created_at >= date_trunc('month', now())
$$;
