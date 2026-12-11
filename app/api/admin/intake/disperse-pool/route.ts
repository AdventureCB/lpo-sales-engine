import { NextRequest, NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase";
import { getSessionUser } from "@/lib/auth";
import { isAuthorizedCron } from "@/lib/cron";
import { assignsPoolOnTouch, nextIntakeOwner, type IntakeSource } from "@/lib/intake";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * One-time / repair: hand out open, unowned deals that received a lead-intent
 * intake signal in the last N days (the pool-pickup rule now does this live).
 *   POST { days?: 14, exclude?: [deal ids], dry?: true }
 * Each deal goes to the engine's rotation for its most recent signal, with a
 * timeline line and an 'assigned' intake event (→ the rep's bell).
 */
export async function POST(req: NextRequest) {
  if (!isAuthorizedCron(req)) { const u = await getSessionUser(); if (!u || u.role !== "admin") return NextResponse.json({ error: "admin only" }, { status: 403 }); }
  let body: { days?: number; exclude?: string[]; dry?: boolean } = {};
  try { body = await req.json(); } catch {}
  const days = Math.min(60, Math.max(1, Number(body.days ?? 14)));
  const exclude = new Set(body.exclude ?? []);
  const db = supabaseAdmin();
  const { data: events } = await db
    .from("intake_events")
    .select("id, created_at, deal_id, email, phone, source_id, intake_sources ( * ), crm_deals ( id, title, status, owner_pipedrive_id, contact_id )")
    .eq("action", "noted")
    .gte("created_at", new Date(Date.now() - days * 86_400_000).toISOString())
    .order("created_at", { ascending: false })
    .limit(500);
  // Latest qualifying signal per deal.
  const byDeal = new Map<string, any>();
  for (const e of (events ?? []) as any[]) {
    const d = e.crm_deals, s = e.intake_sources as IntakeSource | null;
    if (!d || !s || d.status !== "open" || d.owner_pipedrive_id != null || exclude.has(d.id) || !assignsPoolOnTouch(s)) continue;
    if (!byDeal.has(d.id)) byDeal.set(d.id, { deal: d, source: s, event: e });
  }
  const results: any[] = [];
  for (const { deal, source, event } of byDeal.values()) {
    const owner = await nextIntakeOwner(db, source);
    if (owner == null) { results.push({ deal: deal.title, source: source.label, skipped: "no rep available" }); continue; }
    const { data: rep } = await db.from("reps").select("name, email").eq("pipedrive_user_id", owner).maybeSingle();
    results.push({ deal: deal.title, source: source.label, to: rep?.name ?? owner, signalOn: String(event.created_at).slice(0, 10) });
    if (body.dry) continue;
    await db.from("crm_deals").update({ owner_pipedrive_id: owner, ...(rep?.email ? { owner_email: rep.email } : {}), updated_at: new Date().toISOString() }).eq("id", deal.id);
    await db.from("crm_activities").insert({ deal_id: deal.id, contact_id: deal.contact_id, type: "system", subject: `🔀 Assigned to ${rep?.name ?? "a rep"} — ${source.label} signal on an unassigned deal`, body: `This deal was in the pool with no owner when a ${source.label} signal arrived on ${String(event.created_at).slice(0, 10)}. Handed out ${body.days ? `(pool sweep, last ${days} days)` : ""} so someone follows up.`, actor: "intake", occurred_at: new Date().toISOString() });
    await db.from("intake_events").insert({ source_id: source.id, external_id: null, email: event.email, phone: event.phone, action: "assigned", deal_id: deal.id, detail: { sweep: true, from_event: event.id, to: rep?.name ?? owner } });
  }
  return NextResponse.json({ dry: !!body.dry, count: results.length, results });
}
