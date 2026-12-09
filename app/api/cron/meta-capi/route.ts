import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase";
import { isAuthorizedCron } from "@/lib/cron";
import { syncFunnelEvents } from "@/lib/meta-capi";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

/** Every 15 min (pg_cron, migration 00211): queue new CRM funnel transitions and send pending events to Meta. ?dry=1 builds without sending; ?lookback=N days for the first run. */
export async function GET(req: Request) {
  if (!isAuthorizedCron(req)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const q = new URL(req.url).searchParams;
  const r = await syncFunnelEvents(supabaseAdmin(), { dryRun: q.get("dry") === "1", lookbackDays: q.get("lookback") ? Number(q.get("lookback")) : undefined, max: q.get("max") ? Number(q.get("max")) : undefined });
  return NextResponse.json({ ok: !r.error || r.sent > 0, ...r });
}
