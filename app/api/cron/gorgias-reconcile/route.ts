import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase";
import { isAuthorizedCron } from "@/lib/cron";
import { gorgiasConfigured, reconcile } from "@/lib/gorgias";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

/** Hourly (pg_cron, migration 00203): re-sync tickets updated since the last run (−2h overlap). ?since=ISO to backfill further. */
export async function GET(req: Request) {
  if (!isAuthorizedCron(req)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (!gorgiasConfigured()) return NextResponse.json({ ok: false, error: "Gorgias not configured" }, { status: 503 });
  const db = supabaseAdmin();
  const q = new URL(req.url).searchParams;
  const { data: s } = await db.from("gorgias_settings").select("last_reconcile_at").eq("id", true).maybeSingle();
  const since = q.get("since") ?? new Date((s?.last_reconcile_at ? Date.parse(s.last_reconcile_at) : Date.now() - 7 * 86_400_000) - 2 * 3_600_000).toISOString();
  try {
    const r = await reconcile(db, { since, deadlineMs: Date.now() + 100_000, max: q.get("max") ? Number(q.get("max")) : undefined });
    return NextResponse.json({ ok: true, since, ...r });
  } catch (e) {
    return NextResponse.json({ ok: false, since, error: e instanceof Error ? e.message : String(e) }, { status: 500 });
  }
}
