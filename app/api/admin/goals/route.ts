import { NextRequest, NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase";
import { getSessionUser } from "@/lib/auth";
import { isAuthorizedCron } from "@/lib/cron";
import { laToday } from "@/lib/engagement";
import { buildPlan, forecastMonth, inferDefaults, loadActuals, loadGoals, nextMonthLeadNeed, type Scenario } from "@/lib/forecast";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

/**
 * Company goals & forecast (admin).
 *   GET  ?month=YYYY-MM[&summary=1]      inputs, inferred defaults, plan, leads, spend, forecast (+ scenarios unless summary)
 *   POST { month, goals: {...} }          save inputs (null = use inferred); rep_units also writes rep_kpi_goals
 *   POST { month, pull: true }            copy green/yellow from the Revenue page (YTD vs last year) for this and the next 3 months
 *   POST { month, scenario: {...} }       run one custom scenario
 */
async function allowed(req: Request) {
  if (isAuthorizedCron(req)) return true;
  const u = await getSessionUser();
  return !!u && u.role === "admin";
}
const monthAdd = (m: string, n: number) => { const [y, mo] = m.split("-").map(Number); return new Date(Date.UTC(y, mo - 1 + n, 1)).toISOString().slice(0, 7); };

async function compute(db: ReturnType<typeof supabaseAdmin>, month: string, full: boolean, extra?: Scenario) {
  const [goals, inf, act, nextGoals] = await Promise.all([loadGoals(db, month), inferDefaults(db, month), loadActuals(db, month), loadGoals(db, monthAdd(month, 1))]);
  const plan = buildPlan(goals, inf);
  const nextPlan = buildPlan(nextGoals, inf);
  const base = forecastMonth(goals, inf, act, plan, { addReps: 0, removeRepIds: [], label: "Current team" });
  const scenarios = full ? [
    base,
    forecastMonth(goals, inf, act, plan, { addReps: 1, removeRepIds: [], label: "+1 rep" }),
    forecastMonth(goals, inf, act, plan, { addReps: 2, removeRepIds: [], label: "+2 reps" }),
    ...inf.reps.map((r) => forecastMonth(goals, inf, act, plan, { addReps: 0, removeRepIds: [r.repId], label: `without ${r.name.split(" ")[0]}` })),
    forecastMonth(goals, inf, act, plan, { addReps: 0, removeRepIds: [], leadsPerDayOverride: inf.leadsPerDay * 1.5, label: "+50% leads" }),
    forecastMonth(goals, inf, act, plan, { addReps: 1, removeRepIds: [], leadsPerDayOverride: inf.leadsPerDay * 1.5, label: "+1 rep, +50% leads" }),
  ] : [base];
  if (extra) scenarios.push(forecastMonth(goals, inf, act, plan, { ...extra, label: extra.label ?? "Custom" }));
  const remaining = Math.max(0, act.daysInMonth - act.dayOfMonth);
  const leadsNeededNext = nextMonthLeadNeed(nextPlan.repUnitsGoal, inf);
  const cplBlended = inf.cpl.blendedCents;
  const leads = {
    mtd: act.leadsMtd, perDay: inf.leadsPerDay, expectedRestOfMonth: base.leadsExpected, expectedTotal: act.leadsMtd + base.leadsExpected,
    neededRestOfMonth: base.leadsNeeded, neededForNextMonth: leadsNeededNext,
    pipelineUnitsExpected: base.expectedPipelineUnits, newLeadUnitsExpected: base.expectedNewLeadUnits, openPipeline: act.openPipeline.length,
    supportsGoal: base.leadsNeeded == null ? null : base.leadsExpected >= base.leadsNeeded,
    conversion: inf.conversion, lagShares: inf.lagShares, remainingDays: remaining,
  };
  const spend = {
    mtdCents: act.spendMtdCents, cplBlendedCents: cplBlended, channels: inf.cpl.channels, spend30Cents: inf.cpl.spend30Cents, newDeals30: inf.cpl.newDeals30,
    requiredRestOfMonthCents: cplBlended != null && base.leadsNeeded != null ? Math.round(base.leadsNeeded * cplBlended) : null,
    requiredForNextMonthCents: cplBlended != null && leadsNeededNext != null ? Math.round(leadsNeededNext * cplBlended) : null,
    onCurrentPaceCents: cplBlended != null ? Math.round(base.leadsExpected * cplBlended) : null,
  };
  const pace = {
    revenuePctOfGoal: goals.revenueGoalCents ? act.revenueMtdCents / goals.revenueGoalCents : null,
    revenueExpectedPct: goals.revenueGoalCents ? base.revenueP50 / goals.revenueGoalCents : null,
    unitsPctOfTarget: plan.goalUnits ? act.unitsMtd / plan.goalUnits : null,
    monthFraction: act.dayOfMonth / act.daysInMonth,
  };
  return { month, asOf: act.asOf, goals, inferred: full ? inf : { camperShare: inf.camperShare, avgPriceCents: inf.avgPriceCents, nonRepShare: inf.nonRepShare, conversion: inf.conversion, leadsPerDay: inf.leadsPerDay, reps: inf.reps.map((r) => ({ repId: r.repId, name: r.name })) }, plan, actuals: { ...act, openPipeline: undefined }, leads, spend, pace, forecast: base, scenarios: full ? scenarios : undefined };
}

export async function GET(req: NextRequest) {
  if (!(await allowed(req))) return NextResponse.json({ error: "admin only" }, { status: 403 });
  const p = req.nextUrl.searchParams;
  const month = /^\d{4}-\d{2}$/.test(p.get("month") ?? "") ? p.get("month")! : laToday().slice(0, 7);
  try {
    return NextResponse.json(await compute(supabaseAdmin(), month, p.get("summary") !== "1"));
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  if (!(await allowed(req))) return NextResponse.json({ error: "admin only" }, { status: 403 });
  const user = await getSessionUser();
  let body: { month?: string; goals?: Record<string, unknown>; pull?: boolean; scenario?: Scenario } = {};
  try { body = await req.json(); } catch {}
  const month = /^\d{4}-\d{2}$/.test(body.month ?? "") ? body.month! : laToday().slice(0, 7);
  const db = supabaseAdmin();

  if (body.pull) {
    // Same numbers the Revenue page draws: YTD vs last year → goal (green) and normalized (yellow) per month, incl. the future horizon.
    const today = laToday();
    const y = today.slice(0, 4);
    const q = new URLSearchParams({ from: `${y}-01-01`, to: today, cfrom: `${Number(y) - 1}-01-01`, cto: `${Number(y) - 1}${today.slice(4)}`, bucket: "month" });
    const r = await fetch(`${req.nextUrl.origin.replace(/^http:/, "https:")}/api/admin/revenue?${q}`, { headers: { cookie: req.headers.get("cookie") ?? "", authorization: req.headers.get("authorization") ?? "" }, cache: "no-store" });
    if (!r.ok) return NextResponse.json({ error: `revenue page returned ${r.status}` }, { status: 502 });
    const d = await r.json();
    const months: any[] = d?.goal?.months ?? [];
    const rows = months.filter((m) => m.goal != null && m.bucket >= `${month}-01` && m.bucket <= `${monthAdd(month, 3)}-01`).map((m) => ({ month: m.bucket.slice(0, 10), revenue_goal_cents: m.goal, revenue_min_cents: m.normalized ?? m.goal, goal_source: "revenue_page", updated_by: user?.email ?? "cron", updated_at: new Date().toISOString() }));
    if (!rows.length) return NextResponse.json({ error: "no goal months returned" }, { status: 404 });
    for (const row of rows) {
      const { data: ex } = await db.from("company_goals").select("month").eq("month", row.month).maybeSingle();
      if (ex) await db.from("company_goals").update(row).eq("month", row.month); else await db.from("company_goals").insert(row);
    }
    return NextResponse.json({ ok: true, months: rows.map((r) => ({ month: r.month.slice(0, 7), goal: r.revenue_goal_cents, min: r.revenue_min_cents })) });
  }

  if (body.goals) {
    const g = body.goals;
    const num = (v: unknown) => (v === null || v === undefined || v === "" ? null : Number(v));
    const row: Record<string, unknown> = { month: `${month}-01`, updated_by: user?.email ?? "cron", updated_at: new Date().toISOString() };
    if ("revenueGoalCents" in g) { row.revenue_goal_cents = num(g.revenueGoalCents); row.goal_source = "manual"; }
    if ("revenueMinCents" in g) row.revenue_min_cents = num(g.revenueMinCents);
    if ("camperShare" in g) row.camper_share = num(g.camperShare);
    if ("avgPriceCents" in g) row.avg_price_cents = num(g.avgPriceCents);
    if ("decentralizedPct" in g) row.decentralized_pct = Math.min(0.95, Math.max(0, num(g.decentralizedPct) ?? 0));
    if ("noTouchPct" in g) row.no_touch_pct = Math.min(0.95, Math.max(0, num(g.noTouchPct) ?? 0));
    if ("notes" in g) row.notes = g.notes == null ? null : String(g.notes).slice(0, 2000);
    if ("repUnits" in g && g.repUnits && typeof g.repUnits === "object") row.rep_units = Object.fromEntries(Object.entries(g.repUnits as Record<string, unknown>).map(([k, v]) => [k, Math.max(0, Math.round(Number(v) || 0))]));
    const { data: ex } = await db.from("company_goals").select("month").eq("month", row.month as string).maybeSingle();
    const { error } = ex ? await db.from("company_goals").update(row).eq("month", row.month as string) : await db.from("company_goals").insert(row);
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    // Rep unit targets flow straight into the Rep KPI goals (revenue goal = units × average sale).
    if (row.rep_units) {
      const [goals, inf] = await Promise.all([loadGoals(db, month), inferDefaults(db, month)]);
      const price = goals.avgPriceCents ?? inf.avgPriceCents;
      const upserts = Object.entries(row.rep_units as Record<string, number>).map(([repId, units]) => ({ rep_id: repId, month: `${month}-01`, unit_goal: units, revenue_goal_cents: Math.round(units * price), set_by: user?.email ?? "goals", updated_at: new Date().toISOString() }));
      if (upserts.length) await db.from("rep_kpi_goals").upsert(upserts, { onConflict: "rep_id,month" });
    }
    return NextResponse.json({ ok: true });
  }

  if (body.scenario) {
    try { return NextResponse.json(await compute(db, month, false, body.scenario)); }
    catch (e) { return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 }); }
  }
  return NextResponse.json({ error: "nothing to do" }, { status: 400 });
}
