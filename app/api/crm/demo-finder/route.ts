import { NextRequest, NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase";
import { getSessionUser } from "@/lib/auth";
import { zipCoords, zip5, milesBetween } from "@/lib/camper-owners";
import { normalizeEmail, normalizePhone } from "@/lib/identity";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Find camper owners near a location (rep-typed zip). Sales + admin. */
export async function GET(req: NextRequest) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const p = new URL(req.url).searchParams;
  const zip = zip5(p.get("zip"));
  const radius = Math.min(Math.max(Number(p.get("radius") ?? 150) || 150, 10), 1000);
  const version = p.get("version"); // v1 | v2 | (all)
  const willingOnly = p.get("willing") === "1";
  const showOptedOut = p.get("optedOut") === "1" && user.role === "admin"; // admins can review / undo opt-outs
  const q = (p.get("q") ?? "").trim().toLowerCase();

  const SELECT = "id, name, email, phone, city, state, zip, lat, lng, version, camper_order_name, camper_order_at, order_line_items, contact_id, willing_to_demo, willing_at, shopify_customer_id, truck, demo_opt_out, demo_opt_out_at, demo_opt_out_by, demo_opt_out_reason";
  const shape = (o: any, origin: [number, number] | null) => ({
    id: o.id, name: o.name, email: o.email, phone: o.phone, city: o.city, state: o.state, zip: o.zip,
    miles: origin && o.lat != null ? Math.round(milesBetween(origin, [o.lat, o.lng])) : null,
    version: o.version, truck: o.truck ?? null, willing: o.willing_to_demo, willingAt: o.willing_at,
    optedOut: !!o.demo_opt_out, optedOutAt: o.demo_opt_out_at, optedOutBy: o.demo_opt_out_by, optedOutReason: o.demo_opt_out_reason,
    orderName: o.camper_order_name, orderAt: o.camper_order_at, items: o.order_line_items ?? [], contactId: o.contact_id,
    shopifyUrl: o.shopify_customer_id ? `https://admin.shopify.com/store/lone-peak-overland/customers/${String(o.shopify_customer_id).replace(/\D/g, "")}` : null,
  });

  // Name search without a zip (Kyle 10/20): "who is this owner?" — name,
  // email, city or truck, anywhere in the country. Pure lookup; no distance.
  if (!zip && q) {
    const like = `%${q.replace(/[%_]/g, "")}%`;
    let lookup = supabaseAdmin().from("camper_owners").select(SELECT).eq("eligible", true)
      .or(`name.ilike.${like},email.ilike.${like},city.ilike.${like},truck.ilike.${like}`)
      .order("camper_order_at", { ascending: false }).limit(100);
    if (version === "v1" || version === "v2") lookup = lookup.in("version", version === "v1" ? ["v1", "both"] : ["v2", "both"]);
    if (willingOnly) lookup = lookup.eq("willing_to_demo", true);
    lookup = lookup.eq("demo_opt_out", showOptedOut);
    const { data, error } = await lookup;
    if (error) return NextResponse.json({ error: "db error" }, { status: 500 });
    return NextResponse.json({ origin: null, radius: null, count: data?.length ?? 0, owners: (data ?? []).map((o: any) => shape(o, null)) });
  }

  if (!zip) return NextResponse.json({ error: "enter a zip, or a name to look someone up" }, { status: 400 });
  const origin = zipCoords(zip);
  if (!origin) return NextResponse.json({ error: `unknown zip ${zip}` }, { status: 400 });

  // Bounding-box prefilter (uses the lat/lng index; keeps us under the row cap).
  const latPad = radius / 69;
  const lngPad = radius / (69 * Math.max(Math.cos((origin[0] * Math.PI) / 180), 0.01));
  let query = supabaseAdmin()
    .from("camper_owners")
    .select(SELECT)
    .not("lat", "is", null)
    .eq("eligible", true) // fulfilled, not cancelled/refunded camper order only (Kyle 9/23)
    .gte("lat", origin[0] - latPad)
    .lte("lat", origin[0] + latPad)
    .gte("lng", origin[1] - lngPad)
    .lte("lng", origin[1] + lngPad)
    .limit(1000);
  if (version === "v1" || version === "v2") query = query.in("version", version === "v1" ? ["v1", "both"] : ["v2", "both"]);
  if (willingOnly) query = query.eq("willing_to_demo", true);
  // Owners who asked not to be contacted about demos never show to reps.
  query = query.eq("demo_opt_out", showOptedOut);

  const { data, error } = await query;
  if (error) return NextResponse.json({ error: "db error" }, { status: 500 });

  const owners = (data ?? [])
    .map((o: any) => ({ ...o, miles: Math.round(milesBetween(origin, [o.lat, o.lng])) }))
    .filter((o: any) => o.miles <= radius)
    .filter((o: any) => !q || `${o.name} ${o.city} ${o.email} ${o.truck ?? ""}`.toLowerCase().includes(q))
    .sort((a: any, b: any) => a.miles - b.miles)
    .slice(0, 200)
    .map((o: any) => shape(o, origin));

  return NextResponse.json({ origin: { zip, lat: origin[0], lng: origin[1] }, radius, count: owners.length, owners });
}

/** Mark an owner willing / not-willing to demo, opt them out of demo contact, fix their address, or fix their name / phone / email. */
export async function POST(req: NextRequest) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  let body: { id?: string; op?: string; willing?: boolean; note?: string; city?: string; state?: string; zip?: string; optOut?: boolean; reason?: string; name?: string; phone?: string; email?: string };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid json" }, { status: 400 });
  }
  if (!body.id) return NextResponse.json({ error: "id required" }, { status: 400 });
  const db = supabaseAdmin();

  // Manual contact correction (wrong / new number, typo'd email, name) —
  // marked manual so the Shopify sync never puts the old values back.
  if (body.op === "contact") {
    const name = (body.name ?? "").trim().slice(0, 120);
    if (!name) return NextResponse.json({ error: "name required" }, { status: 400 });
    const rawPhone = (body.phone ?? "").trim();
    const phone = rawPhone ? normalizePhone(rawPhone) : null;
    if (rawPhone && !phone) return NextResponse.json({ error: "that phone number doesn't look dialable (10 digits, or +country code)" }, { status: 400 });
    const rawEmail = (body.email ?? "").trim();
    const email = rawEmail ? normalizeEmail(rawEmail) : null;
    if (rawEmail && !email) return NextResponse.json({ error: "that email doesn't look valid" }, { status: 400 });
    if (!phone && !email) return NextResponse.json({ error: "keep at least a phone or an email" }, { status: 400 });
    const { error } = await db.from("camper_owners").update({ name, phone, email, contact_manual: true }).eq("id", body.id);
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    return NextResponse.json({ ok: true, name, phone, email });
  }

  // Manual address correction (customer moved) — re-geocode, and mark it
  // manual so the sync never overwrites it with the billing address again.
  if (body.op === "address") {
    const z = zip5(body.zip);
    if (!z) return NextResponse.json({ error: "a valid US zip is required" }, { status: 400 });
    const coords = zipCoords(z);
    if (!coords) return NextResponse.json({ error: `unknown zip ${z}` }, { status: 400 });
    const { error } = await db
      .from("camper_owners")
      .update({
        city: body.city?.trim() || null,
        state: (body.state ?? "").trim().toUpperCase().slice(0, 2) || null,
        zip: z,
        lat: coords[0],
        lng: coords[1],
        address_manual: true,
      })
      .eq("id", body.id);
    return NextResponse.json({ ok: !error, lat: coords[0], lng: coords[1], zip: z });
  }

  // "Don't contact about demos": drops them from every rep's results. Undo is
  // admin-only (the owner asked; a rep shouldn't be able to put them back).
  if (body.op === "optout") {
    const on = body.optOut !== false;
    if (!on && user.role !== "admin") return NextResponse.json({ error: "Only an admin can put someone back on the demo list." }, { status: 403 });
    const { error } = await db.from("camper_owners").update({
      demo_opt_out: on,
      demo_opt_out_at: on ? new Date().toISOString() : null,
      demo_opt_out_by: on ? user.email : null,
      demo_opt_out_reason: on ? (body.reason ?? "").trim().slice(0, 300) || null : null,
      ...(on ? { willing_to_demo: false, willing_at: null, willing_by: null } : {}),
    }).eq("id", body.id);
    return NextResponse.json({ ok: !error });
  }

  const patch: Record<string, unknown> = {
    willing_to_demo: !!body.willing,
    willing_at: body.willing ? new Date().toISOString() : null,
    willing_by: body.willing ? user.email : null,
  };
  if (typeof body.note === "string") patch.notes = body.note.slice(0, 500);
  const { error } = await db.from("camper_owners").update(patch).eq("id", body.id);
  return NextResponse.json({ ok: !error });
}
