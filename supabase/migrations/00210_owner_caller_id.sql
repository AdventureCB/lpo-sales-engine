-- Caller ID for Demo Finder owners (Kyle 12/9): when a camper owner calls or
-- texts, show their name and V1/V2 instead of a bare number. contacts_by_phones
-- now falls back to camper_owners when no CRM contact carries the phone, and
-- always returns the owner's version when the number (or the linked contact)
-- is a known camper owner. Shape is a superset of the old one, so every caller
-- keeps working.
drop function if exists public.contacts_by_phones(text[]);
create or replace function public.contacts_by_phones(p_phones text[])
returns table(phone text, contact_id uuid, contact_name text, crm_deal_id uuid, deal_title text, owner_version text, owner_name text, owner_order text)
language sql stable as $$
  with p as (select distinct x as phone from unnest(p_phones) as x),
  c as (
    select distinct on (p.phone) p.phone, c.id, c.name
    from p join crm_contacts c on c.phones @> jsonb_build_array(jsonb_build_object('e164', p.phone))
    order by p.phone, c.updated_at desc
  ),
  o as (
    select distinct on (p.phone) p.phone, o.name, o.version, o.contact_id, o.camper_order_name
    from p join camper_owners o on o.phone = p.phone
    order by p.phone, o.camper_order_at desc nulls last
  ),
  pick as (
    select p.phone,
           coalesce(c.id, o.contact_id) as contact_id,
           coalesce(c.name, o.name) as contact_name,
           coalesce(o.version, o2.version) as owner_version,
           coalesce(o.name, o2.name) as owner_name,
           coalesce(o.camper_order_name, o2.camper_order_name) as owner_order
    from p
    left join c on c.phone = p.phone
    left join o on o.phone = p.phone
    left join lateral (select version, name, camper_order_name from camper_owners x where x.contact_id = c.id order by x.camper_order_at desc nulls last limit 1) o2 on c.id is not null
  )
  select pick.phone, pick.contact_id, pick.contact_name, d.id, d.title, pick.owner_version, pick.owner_name, pick.owner_order
  from pick
  left join lateral (
    select id, title from crm_deals where contact_id = pick.contact_id
    order by (status = 'open') desc, updated_at desc limit 1
  ) d on pick.contact_id is not null
  where pick.contact_id is not null or pick.contact_name is not null
$$;

-- Single-number lookup used by caller-ID pops and the texts context rail.
create or replace function public.owner_by_phone(p_phone text)
returns table(name text, version text, contact_id uuid, camper_order_name text, camper_order_at timestamptz, city text, state text)
language sql stable as $$
  select name, version, contact_id, camper_order_name, camper_order_at, city, state
  from camper_owners where phone = p_phone order by camper_order_at desc nulls last limit 1
$$;
