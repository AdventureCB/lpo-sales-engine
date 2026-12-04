import { NextRequest, NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase";
import { getSessionUser } from "@/lib/auth";
import { computeRoutingWeights, getRoutingConfig, DEFAULT_ROUTING, type RoutingConfig } from "@/lib/routing-weights";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

/**
 * Admin: weighted-routing panel.
 *   GET  → config, latest shares (with inputs), per-engine "actual vs weighted" split for the last 7 days
 *   POST { config: {...} } | { recompute: true }
 */
export async function GET() {
  const user = await getSessionUser();
  if (!user || user.role !== "admin") return NextResponse.json({ error: "admin only" }, { status: 403 });
  const db = supabaseAdmin();
  const config = await getRoutingConfig(db);
  const { data: latest } = await db.from("routing_weights").select("computed_on").order("computed_on", { ascending: false }).limit(1).maybeSingle();
  const { data: weights } = latest
    ? await db.from("routing_weights").select("*, reps ( name )").eq("computed_on", latest.computed_on).order("share", { ascending: false })
    : { data: [] as any[] };
  // Preview: how the last 7 days of routed leads were split per engine vs what the shares would do.
  const since = new Date(Date.now() - 7 * 86_400_000).toISOString();
  const { data: events } = await db.from("intake_events").select("source_id, deal_id, action, intake_sources ( label ), crm_deals ( owner_pipedrive_id )").eq("action", "created").gte("created_at", since).limit(5000);
  const perEngine = new Map<string, { label: string; total: number; byRep: Record<string, number> }>();
  for (const e of (events ?? []) as any[]) {
    const pd = e.crm_deals?.owner_pipedrive_id; if (pd == null) continue;
    if (/hot list/i.test(e.intake_sources?.label ?? "")) continue; // stays on plain round-robin, not part of the shares
    const k = e.source_id; const cur = perEngine.get(k) ?? { label: e.intake_sources?.label ?? k, total: 0, byRep: {} as Record<string, number> };
    cur.total++; cur.byRep[pd] = (cur.byRep[pd] ?? 0) + 1; perEngine.set(k, cur);
  }
  const { data: away } = await db.from("rep_away").select("rep_id, start_date, end_date, reason, reps ( name )").is("cleared_at", null).order("start_date", { ascending: false }).limit(50);
  return NextResponse.json({
    config, computedOn: latest?.computed_on ?? null,
    weights: (weights ?? []).map((w: any) => ({ ...w, name: w.reps?.name ?? w.rep_id, reps: undefined })),
    engines: [...perEngine.values()].sort((a, b) => b.total - a.total),
    away: away ?? [],
  });
}

export async function POST(req: NextRequest) {
  const user = await getSessionUser();
  if (!user || user.role !== "admin") return NextResponse.json({ error: "admin only" }, { status: 403 });
  let body: { config?: Partial<RoutingConfig>; recompute?: boolean } = {};
  try { body = await req.json(); } catch {}
  const db = supabaseAdmin();
  if (body.config) {
    const cur = await getRoutingConfig(db);
    const next: RoutingConfig = { ...cur };
    for (const k of Object.keys(DEFAULT_ROUTING) as (keyof RoutingConfig)[]) {
      const v = (body.config as any)[k];
      if (v === undefined) continue;
      if (k === "enabled") next.enabled = !!v;
      else if (typeof v === "number" && Number.isFinite(v)) (next as any)[k] = v;
    }
    if (next.floor * 2 > 1 || next.ceiling < next.floor) return NextResponse.json({ error: "floor/ceiling don't make sense" }, { status: 400 });
    await db.from("crm_sync_state").upsert({ key: "routing_weights_config", value: next, updated_at: new Date().toISOString() }, { onConflict: "key" });
    await db.from("crm_activities").insert({ type: "system", subject: `⚖️ Lead routing ${next.enabled ? "WEIGHTED (on)" : "equal (preview)"} — ${Math.round(next.attempt_weight * 100)}/${Math.round(next.contact_weight * 100)} attempt/contact, floor ${Math.round(next.floor * 100)}%, ceiling ${Math.round(next.ceiling * 100)}%`, actor: user.email, occurred_at: new Date().toISOString(), meta: { routing_config: next } }).then(() => {}, () => {});
  }
  const r = await computeRoutingWeights(db);
  return NextResponse.json({ ok: true, computedOn: r.computedOn, config: r.config });
}
