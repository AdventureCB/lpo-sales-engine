import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase";
import { isAuthorizedCron } from "@/lib/cron";
import { laToday } from "@/lib/engagement";
import { rollupEngagementDay, snapshotMonth } from "@/lib/kpi";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

/**
 * Engagement rollup (migration 00205): nightly → yesterday + today; hourly ?today=1 → today only.
 * Backfill: ?from=YYYY-MM-DD&to=YYYY-MM-DD (≤ 40 days per call). On the 1st, also snapshots last month's KPIs.
 */
function shift(d: string, n: number) { const x = new Date(`${d}T12:00:00Z`); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); }

export async function GET(req: Request) {
  if (!isAuthorizedCron(req)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const q = new URL(req.url).searchParams;
  const db = supabaseAdmin();
  const today = laToday();
  let days: string[] = [];
  if (q.get("from") && q.get("to")) {
    for (let d = q.get("from")!; d <= q.get("to")! && days.length < 40; d = shift(d, 1)) days.push(d);
  } else if (q.get("today")) days = [today];
  else days = [shift(today, -1), today];
  // A day's compute can take ~15–20s; stop starting new days at 80s so the
  // response always lands inside the 120s function limit.
  const deadline = Date.now() + 80_000;
  const done: Record<string, number> = {};
  for (const d of days) {
    if (Date.now() > deadline) break;
    try { done[d] = await rollupEngagementDay(db, d); } catch (e) { done[d] = -1; console.error("rollup failed", d, e); }
  }
  let snapshot: unknown = null;
  if (!q.get("today") && !q.get("from") && today.endsWith("-01")) {
    const prev = shift(today, -1).slice(0, 7);
    snapshot = await snapshotMonth(db, prev).catch((e) => ({ error: e instanceof Error ? e.message : String(e) }));
  }
  return NextResponse.json({ ok: true, days: done, snapshot });
}
