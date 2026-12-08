import { NextRequest, NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase";
import { getSessionUser } from "@/lib/auth";
import { isAuthorizedCron } from "@/lib/cron";
import { computeRepKpis, kpiConfig, monthBounds, snapshotMonth, type RepKpis } from "@/lib/kpi";
import { laToday } from "@/lib/engagement";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Rep KPI scorecards. Admin (or cron bearer for tooling) until kpi.rep_visible.
 *   GET  ?month=YYYY-MM          → live numbers for that month + 6-month history (snapshots; past months computed + stored if missing)
 *   POST { goals: [{ repId, month, unitGoal, revenueGoalCents }] } | { config: {...} } | { snapshot: "YYYY-MM" }
 */
async function allowed(req: Request) {
  if (isAuthorizedCron(req)) return true;
  const u = await getSessionUser();
  return !!u && u.role === "admin";
}
const shiftMonth = (m: string, n: number) => { const [y, mo] = m.split("-").map(Number); const d = new Date(Date.UTC(y, mo - 1 + n, 1)); return d.toISOString().slice(0, 7); };

export async function GET(req: NextRequest) {
  if (!(await allowed(req))) return NextResponse.json({ error: "admin only" }, { status: 403 });
  const db = supabaseAdmin();
  const thisMonth = laToday().slice(0, 7);
  const month = /^\d{4}-\d{2}$/.test(req.nextUrl.searchParams.get("month") ?? "") ? req.nextUrl.searchParams.get("month")! : thisMonth;
  const live = await computeRepKpis(db, month);
  // History: last 6 months before `month`, from snapshots (compute + store when missing).
  const months = Array.from({ length: 6 }, (_, i) => shiftMonth(month, -(i + 1))).filter((m) => m >= "2026-08");
  const { data: snaps } = await db.from("rep_kpi_monthly").select("rep_id, month, data, locked").in("month", months.map((m) => `${m}-01`));
  const have = new Set((snaps ?? []).map((s) => `${s.month.slice(0, 7)}`));
  const history: { month: string; reps: RepKpis[] }[] = [];
  for (const m of months) {
    if (!have.has(m)) { try { await snapshotMonth(db, m); } catch {} }
  }
  const { data: snaps2 } = await db.from("rep_kpi_monthly").select("rep_id, month, data").in("month", months.map((m) => `${m}-01`));
  for (const m of months) history.push({ month: m, reps: (snaps2 ?? []).filter((s) => s.month.startsWith(m)).map((s) => s.data as RepKpis) });
  const { data: reps } = await db.from("reps").select("id, name").eq("active", true);
  return NextResponse.json({ ...live, isCurrent: month === thisMonth, bounds: monthBounds(month), history, repNames: Object.fromEntries((reps ?? []).map((r) => [r.id, r.name])) });
}

export async function POST(req: NextRequest) {
  if (!(await allowed(req))) return NextResponse.json({ error: "admin only" }, { status: 403 });
  const user = await getSessionUser();
  let body: { goals?: { repId: string; month: string; unitGoal: number | null; revenueGoalCents: number | null }[]; config?: Record<string, unknown>; snapshot?: string } = {};
  try { body = await req.json(); } catch {}
  const db = supabaseAdmin();
  if (body.goals?.length) {
    const rows = body.goals.filter((g) => g.repId && /^\d{4}-\d{2}$/.test(g.month)).map((g) => ({
      rep_id: g.repId, month: `${g.month}-01`, unit_goal: g.unitGoal == null || g.unitGoal === ("" as any) ? null : Math.max(0, Math.round(Number(g.unitGoal))),
      revenue_goal_cents: g.revenueGoalCents == null ? null : Math.max(0, Math.round(Number(g.revenueGoalCents))), set_by: user?.email ?? "cron", updated_at: new Date().toISOString(),
    }));
    const { error } = await db.from("rep_kpi_goals").upsert(rows, { onConflict: "rep_id,month" });
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    return NextResponse.json({ ok: true, saved: rows.length });
  }
  if (body.config) {
    const allowedKeys = ["engagement_good", "engagement_bad", "attempt_target", "contact_target", "review_min", "rep_visible"];
    const patch = Object.fromEntries(Object.entries(body.config).filter(([k]) => allowedKeys.includes(k)));
    const cur = await kpiConfig(db);
    const { data: row } = await db.from("rep_activity_config").select("config").eq("id", true).maybeSingle();
    const config = { ...((row?.config as Record<string, unknown>) ?? {}), kpi: { ...cur, ...patch } };
    await db.from("rep_activity_config").update({ config }).eq("id", true);
    return NextResponse.json({ ok: true, kpi: config.kpi });
  }
  if (body.snapshot && /^\d{4}-\d{2}$/.test(body.snapshot)) {
    const r = await snapshotMonth(db, body.snapshot);
    return NextResponse.json({ ok: true, ...r });
  }
  return NextResponse.json({ error: "nothing to do" }, { status: 400 });
}
