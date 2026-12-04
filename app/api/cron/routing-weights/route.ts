import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase";
import { isAuthorizedCron } from "@/lib/cron";
import { computeRoutingWeights } from "@/lib/routing-weights";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

/** Nightly (pg_cron 09:30 UTC): recompute weighted-routing shares (migration 00197). */
export async function GET(req: Request) {
  if (!isAuthorizedCron(req)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  try {
    const r = await computeRoutingWeights(supabaseAdmin());
    return NextResponse.json({ ok: true, computedOn: r.computedOn, enabled: r.config.enabled, shares: r.weights.map((w) => ({ rep: w.name, share: Math.round(w.share * 100), away: w.away, leads: w.leads })) });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "failed" }, { status: 500 });
  }
}
