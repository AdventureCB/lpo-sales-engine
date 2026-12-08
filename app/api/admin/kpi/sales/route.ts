import { NextRequest, NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase";
import { getSessionUser } from "@/lib/auth";
import { isAuthorizedCron } from "@/lib/cron";
import { monthBounds } from "@/lib/kpi";
import { laToday } from "@/lib/engagement";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Sales-volume drill-down for the KPI tile: one rep, one month —
 *   confirmed = won deals whose SALE date (sold_at, else won_at) falls in the month
 *   deposits  = deals that entered a deposit stage in the month (stage_changed_at) plus
 *               commission journeys with deposit_started_at in the month
 * GET ?rep=<rep id>&month=YYYY-MM   (admin, or the rep themself once kpi.rep_visible)
 */
export async function GET(req: NextRequest) {
  const user = await getSessionUser();
  if (!user && !isAuthorizedCron(req)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const p = req.nextUrl.searchParams;
  const repId = p.get("rep");
  const month = /^\d{4}-\d{2}$/.test(p.get("month") ?? "") ? p.get("month")! : laToday().slice(0, 7);
  if (!repId) return NextResponse.json({ error: "rep required" }, { status: 400 });
  const db = supabaseAdmin();
  if (user && user.role !== "admin") {
    const { data: cfg } = await db.from("rep_activity_config").select("config").eq("id", true).maybeSingle();
    if (!(cfg?.config as any)?.kpi?.rep_visible || user.repId !== repId) return NextResponse.json({ error: "admin only" }, { status: 403 });
  }
  const { data: rep } = await db.from("reps").select("id, name, email, pipedrive_user_id").eq("id", repId).maybeSingle();
  if (!rep) return NextResponse.json({ error: "no such rep" }, { status: 404 });
  const { startIso, endIso } = monthBounds(month);
  const pd = rep.pipedrive_user_id;

  const [{ data: won }, { data: stages }, { data: journeys }] = await Promise.all([
    pd == null ? { data: [] } : db.from("crm_deals").select("id, title, value_cents, won_at, sold_at, sold_source, truck_model, deal_sources ( name ), crm_contacts ( name, emails )").eq("status", "won").eq("owner_pipedrive_id", pd)
      .or(`and(sold_at.gte.${startIso},sold_at.lt.${endIso}),and(sold_at.is.null,won_at.gte.${startIso},won_at.lt.${endIso})`).order("sold_at", { ascending: false }).limit(500),
    db.from("crm_stages").select("id, name"),
    db.from("sales_journeys").select("id, pipedrive_deal_id, state, deposit_started_at, confirmed_at, eligible_total_cents").eq("rep_id", rep.id).gte("deposit_started_at", startIso).lt("deposit_started_at", endIso).limit(500),
  ]);
  const depositStageIds = (stages ?? []).filter((s) => /deposit placed|confirmation scheduled/i.test(s.name)).map((s) => s.id);
  const { data: depositDeals } = pd == null || !depositStageIds.length ? { data: [] } : await db.from("crm_deals").select("id, title, value_cents, status, stage_changed_at, pipedrive_deal_id, crm_stages ( name ), deal_sources ( name ), crm_contacts ( name, emails )").eq("owner_pipedrive_id", pd).in("stage_id", depositStageIds).gte("stage_changed_at", startIso).lt("stage_changed_at", endIso).order("stage_changed_at", { ascending: false }).limit(500);

  const confirmed = (won ?? []).map((d: any) => ({ id: d.id, title: d.title, contact: d.crm_contacts?.name ?? null, valueCents: Number(d.value_cents ?? 0), soldAt: d.sold_at ?? d.won_at, soldSource: d.sold_source ?? "won_at", wonAt: d.won_at, truck: d.truck_model, source: d.deal_sources?.name ?? null }));
  // Commission journeys are the Shopify-order view of the same sales. Native
  // deals carry no Pipedrive id, so match journeys to deals by the customer's
  // email instead; only a journey with no deal at all is listed (by customer name).
  const { data: jOrders } = (journeys ?? []).length ? await db.from("sales_orders").select("journey_id, customer_email, customer_name_norm, order_number").in("journey_id", (journeys ?? []).map((j) => j.id)) : { data: [] };
  const dealEmails = new Set<string>();
  for (const d of [...(won ?? []), ...(depositDeals ?? [])] as any[]) for (const e of (d.crm_contacts?.emails ?? []) as any[]) if (e?.value) dealEmails.add(String(e.value).toLowerCase());
  const seenPd = new Set((depositDeals ?? []).map((d: any) => d.pipedrive_deal_id).filter(Boolean));
  const orphanJourneys = (journeys ?? []).filter((j) => {
    if (j.pipedrive_deal_id && seenPd.has(j.pipedrive_deal_id)) return false;
    const mine = (jOrders ?? []).filter((o) => o.journey_id === j.id);
    return !mine.some((o) => o.customer_email && dealEmails.has(String(o.customer_email).toLowerCase()));
  });
  const deposits = [
    ...(depositDeals ?? []).map((d: any) => ({ id: d.id, title: d.title, contact: d.crm_contacts?.name ?? null, valueCents: Number(d.value_cents ?? 0), at: d.stage_changed_at, stage: d.crm_stages?.name ?? null, status: d.status, source: d.deal_sources?.name ?? null })),
    ...orphanJourneys.map((j) => {
      const mine = (jOrders ?? []).filter((o) => o.journey_id === j.id);
      const who = mine.map((o) => o.customer_name_norm).find(Boolean);
      return { id: null, title: `Shopify · ${who ? who.replace(/\b\w/g, (c: string) => c.toUpperCase()) : mine.map((o) => o.order_number).filter(Boolean).join(", ") || "order"}`, contact: mine.map((o) => o.customer_email).find(Boolean) ?? null, valueCents: Number(j.eligible_total_cents ?? 0), at: j.deposit_started_at, stage: j.state, status: j.state, source: "Shopify order (no CRM deal)" };
    }),
  ].sort((a, b) => String(b.at).localeCompare(String(a.at)));
  return NextResponse.json({ rep: { id: rep.id, name: rep.name }, month, confirmed, deposits, totals: { units: confirmed.length, revenueCents: confirmed.reduce((a, d) => a + d.valueCents, 0), deposits: deposits.length } });
}
