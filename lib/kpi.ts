import type { SupabaseClient } from "@supabase/supabase-js";
import { computeEngagement, laToday } from "./engagement";
import { scoreboardReps } from "./scoreboard-reps";

/**
 * Rep KPI scorecards (Kyle 12/8). Four KPIs, each with a status:
 *   sales      units ≥ unit goal OR revenue ≥ revenue goal (won deals by owner, won_at in month)
 *   engagement MTD average of daily productive share (rep_engagement_daily; working days only: ≥2h observed weekdays, ≥4h weekends)
 *              ≥ good (80) → ok · ≥ bad (65) → warn · else → bad
 *   leads      RAW attempted% / contacted% vs 80 / 20 decide the status (Kyle 12/8: part-time reps
 *              aren't punished for a smaller share). The rep's share of the month's leads is shown
 *              beside it so they know what they were given; the share-weighted index
 *              (handled ÷ team leads × fair share) is kept as a secondary number.
 *   reviews    average call-review score, exactly as the Reviews page computes it: rows not excluded_from_score,
 *              hit 1 / partial 0.5 / missed 0 over five principles + outcome bonus, capped at 5; ≥ review_min (3)
 * Reviewed weekly (Monday), recorded monthly (rep_kpi_monthly snapshots; locked after month end).
 */

export type Status = "ok" | "warn" | "bad" | "na";
export interface KpiConfig { engagement_good: number; engagement_bad: number; attempt_target: number; contact_target: number; review_min: number; rep_visible: boolean }
export const DEFAULT_KPI_CONFIG: KpiConfig = { engagement_good: 80, engagement_bad: 65, attempt_target: 80, contact_target: 20, review_min: 3, rep_visible: false };

export interface RepKpis {
  repId: string; name: string; email: string | null; pipedriveUserId: number | null;
  sales: { units: number; revenueCents: number; unitGoal: number | null; revenueGoalCents: number | null; goalMonth: string | null; status: Status; pctOfGoal: number | null };
  engagement: { avgPct: number | null; days: number; weightedPct: number | null; status: Status; daily: { day: string; pct: number | null; observedS: number }[] };
  leads: { leads: number; attempted: number; contacted: number; attemptRate: number | null; contactRate: number | null; share: number | null; fairShare: number; attemptIndex: number | null; contactIndex: number | null; teamLeads: number; status: Status };
  reviews: { avg: number | null; count: number; status: Status };
  overall: Status;
}

export function monthBounds(month: string): { start: string; end: string; startIso: string; endIso: string } {
  const [y, m] = month.split("-").map(Number);
  const start = `${month}-01`;
  const endDate = new Date(Date.UTC(y, m, 1)); // first of next month
  const end = endDate.toISOString().slice(0, 10);
  // PT month bounds: midnight PT ≈ 08:00Z (07:00Z in DST); use the engagement helper's convention via Intl.
  const toIso = (d: string) => { const parts = new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", timeZoneName: "shortOffset" }).formatToParts(new Date(`${d}T12:00:00Z`)); const off = parts.find((p) => p.type === "timeZoneName")?.value ?? "GMT-8"; const h = Number(off.replace("GMT", "")) || -8; return new Date(Date.parse(`${d}T00:00:00Z`) - h * 3_600_000).toISOString(); };
  return { start, end, startIso: toIso(start), endIso: toIso(end) };
}

export async function kpiConfig(db: SupabaseClient): Promise<KpiConfig> {
  const { data } = await db.from("rep_activity_config").select("config").eq("id", true).maybeSingle();
  return { ...DEFAULT_KPI_CONFIG, ...(((data?.config as any)?.kpi ?? {}) as Partial<KpiConfig>) };
}

/** Roll one PT day of engagement into rep_engagement_daily. */
export async function rollupEngagementDay(db: SupabaseClient, date: string): Promise<number> {
  const rows = await computeEngagement(db, date);
  const out = rows.filter((r) => r.email).map((r) => ({
    rep_email: r.email, day: date, observed_s: r.observedS, productive_s: r.productiveS, engaged_s: r.engagedS, talking_s: r.talkingS, dialing_s: r.dialingS,
    idle_s: r.idleS, away_s: r.awayS, productive_pct: r.productivePct == null ? null : Math.round(r.productivePct * 1000) / 1000, dials: r.dials, connects: r.connects, computed_at: new Date().toISOString(),
  }));
  if (out.length) await db.from("rep_engagement_daily").upsert(out, { onConflict: "rep_email,day" });
  return out.length;
}

const statusOf = (v: number | null, good: number, bad: number): Status => (v == null ? "na" : v >= good ? "ok" : v >= bad ? "warn" : "bad");
const worst = (xs: Status[]): Status => (xs.includes("bad") ? "bad" : xs.includes("warn") ? "warn" : xs.every((x) => x === "na") ? "na" : "ok");

export async function computeRepKpis(db: SupabaseClient, month: string): Promise<{ month: string; asOf: string; config: KpiConfig; reps: RepKpis[]; team: { leads: number; attempted: number; contacted: number; units: number; revenueCents: number } }> {
  const cfg = await kpiConfig(db);
  const { start, end, startIso, endIso } = monthBounds(month);
  const today = laToday();
  const asOf = end <= today ? end : today;
  const roster = await scoreboardReps(db);
  const { data: repRows } = await db.from("reps").select("id, name, email, pipedrive_user_id").in("id", roster.map((r) => r.id));
  const reps = (repRows ?? []).sort((a, b) => roster.findIndex((r) => r.id === a.id) - roster.findIndex((r) => r.id === b.id));
  const pdIds = reps.map((r) => r.pipedrive_user_id).filter((x): x is number => x != null);

  const [{ data: won }, { data: goals }, { data: daily }, { data: reviews }, { data: weights }, teamReport] = await Promise.all([
    // Sale date = coalesce(sold_at, won_at) (12/8): a deal confirmed late lands in the month the customer actually bought.
    db.from("crm_deals").select("owner_pipedrive_id, value_cents, won_at, sold_at").eq("status", "won").in("owner_pipedrive_id", pdIds.length ? pdIds : [-1])
      .or(`and(sold_at.gte.${startIso},sold_at.lt.${endIso}),and(sold_at.is.null,won_at.gte.${startIso},won_at.lt.${endIso})`).limit(5000),
    db.from("rep_kpi_goals").select("rep_id, month, unit_goal, revenue_goal_cents").lte("month", start).order("month", { ascending: false }),
    db.from("rep_engagement_daily").select("rep_email, day, observed_s, productive_pct, productive_s").gte("day", start).lt("day", end).in("rep_email", reps.map((r) => r.email).filter(Boolean) as string[]),
    // Same rows + math as the Reviews page: excluded reviews don't count; effective score = min(5, scorecard + outcome bonus).
    db.from("call_reviews").select("rep, review, created_at, excluded_from_score, bonus").gte("created_at", startIso).lt("created_at", endIso).in("rep", reps.map((r) => r.name)).limit(5000),
    db.from("routing_weights").select("pipedrive_user_id, share, computed_on").order("computed_on", { ascending: false }).limit(50),
    db.rpc("lead_handling_report", { p_from: startIso, p_to: endIso, p_owner_pd: null, p_exclude_hotlist: true, p_status: "all" }),
  ]);
  const teamTot = (teamReport.data as any)?.totals ?? { leads: 0, attempted: 0, contacted: 0 };
  const teamLeads = Number(teamTot.leads ?? 0);
  const latestOn = weights?.[0]?.computed_on;
  const shareByPd = new Map((weights ?? []).filter((w) => w.computed_on === latestOn).map((w) => [Number(w.pipedrive_user_id), Number(w.share)]));

  const perRep = await Promise.all(reps.map(async (rep) => {
    const pd = rep.pipedrive_user_id;
    // 1. Sales
    const mine = (won ?? []).filter((d) => d.owner_pipedrive_id === pd);
    const units = mine.length, revenueCents = mine.reduce((a, d) => a + Number(d.value_cents ?? 0), 0);
    const goal = (goals ?? []).find((g) => g.rep_id === rep.id) ?? null; // latest row at or before this month
    const unitGoal = goal?.unit_goal ?? null, revenueGoalCents = goal?.revenue_goal_cents != null ? Number(goal.revenue_goal_cents) : null;
    const unitPct = unitGoal ? units / unitGoal : null, revPct = revenueGoalCents ? revenueCents / revenueGoalCents : null;
    const pctOfGoal = unitPct == null && revPct == null ? null : Math.max(unitPct ?? 0, revPct ?? 0);
    const salesStatus: Status = pctOfGoal == null ? "na" : pctOfGoal >= 1 ? "ok" : pctOfGoal >= 0.6 ? "warn" : "bad";
    // 2. Engagement (MTD average of daily productive %, days with ≥ 30 min observed)
    // A day counts toward the average only when it was a working day: ≥ 2h observed on a
    // weekday, ≥ 4h on a weekend (Kyle 12/14 — an hour's check-in on a Saturday is not a day).
    const countsAsDay = (d: { day: string; observed_s: number }) => { const dow = new Date(`${d.day}T12:00:00Z`).getUTCDay(); return Number(d.observed_s) >= (dow === 0 || dow === 6 ? 4 : 2) * 3600; };
    const days = (daily ?? []).filter((d) => d.rep_email === rep.email && countsAsDay(d) && d.productive_pct != null).sort((a, b) => a.day.localeCompare(b.day));
    const avgPct = days.length ? (days.reduce((a, d) => a + Number(d.productive_pct), 0) / days.length) * 100 : null;
    const obsTot = days.reduce((a, d) => a + Number(d.observed_s), 0);
    const weightedPct = obsTot ? (days.reduce((a, d) => a + Number(d.productive_s), 0) / obsTot) * 100 : null;
    // 3. Leads — weighted by share
    let leads = 0, attempted = 0, contacted = 0;
    if (pd != null) {
      const r = await db.rpc("lead_handling_report", { p_from: startIso, p_to: endIso, p_owner_pd: pd, p_exclude_hotlist: true, p_status: "all" });
      const t = (r.data as any)?.totals ?? {};
      leads = Number(t.leads ?? 0); attempted = Number(t.attempted ?? 0); contacted = Number(t.contacted ?? 0);
    }
    const fairShare = shareByPd.get(Number(pd)) ?? (reps.length ? 1 / reps.length : 1);
    const expected = teamLeads * fairShare;
    const attemptRate = leads ? (attempted / leads) * 100 : null, contactRate = leads ? (contacted / leads) * 100 : null;
    const attemptIndex = expected > 0 ? (attempted / expected) * 100 : null, contactIndex = expected > 0 ? (contacted / expected) * 100 : null;
    // Status on the RAW rates (Kyle 12/8: part-timers aren't punished for a
    // smaller share); the share and the weighted index are shown for awareness.
    const leadStatus: Status = attemptRate == null ? "na" : worst([
      statusOf(attemptRate, cfg.attempt_target, cfg.attempt_target * 0.75),
      statusOf(contactRate, cfg.contact_target, cfg.contact_target * 0.75),
    ]);
    // 4. Reviews
    const scores = (reviews ?? []).filter((r) => r.rep === rep.name && !r.excluded_from_score).map((r) => { const s = reviewScore(r.review); return s == null ? null : Math.min(5, s + Number(r.bonus ?? 0)); }).filter((s): s is number => s != null);
    const avg = scores.length ? scores.reduce((a, b) => a + b, 0) / scores.length : null;
    const reviewStatus: Status = avg == null ? "na" : avg >= cfg.review_min ? "ok" : avg >= cfg.review_min - 0.5 ? "warn" : "bad";

    const out: RepKpis = {
      repId: rep.id, name: rep.name, email: rep.email, pipedriveUserId: pd,
      sales: { units, revenueCents, unitGoal, revenueGoalCents, goalMonth: goal?.month ?? null, status: salesStatus, pctOfGoal },
      engagement: { avgPct, days: days.length, weightedPct, status: statusOf(avgPct, cfg.engagement_good, cfg.engagement_bad), daily: days.map((d) => ({ day: d.day, pct: d.productive_pct == null ? null : Number(d.productive_pct), observedS: Number(d.observed_s) })) },
      leads: { leads, attempted, contacted, attemptRate, contactRate, share: teamLeads ? leads / teamLeads : null, fairShare, attemptIndex, contactIndex, teamLeads, status: leadStatus },
      reviews: { avg, count: scores.length, status: reviewStatus },
      overall: "na",
    };
    out.overall = worst([out.sales.status, out.engagement.status, out.leads.status, out.reviews.status]);
    return out;
  }));

  return {
    month, asOf, config: cfg, reps: perRep,
    team: { leads: teamLeads, attempted: Number(teamTot.attempted ?? 0), contacted: Number(teamTot.contacted ?? 0), units: perRep.reduce((a, r) => a + r.sales.units, 0), revenueCents: perRep.reduce((a, r) => a + r.sales.revenueCents, 0) },
  };
}

/** hit 1 · partial 0.5 · missed 0 over the five principles → 0..5; null when the review is incomplete. */
export function reviewScore(review: any): number | null {
  const sc = Array.isArray(review?.scorecard) ? review.scorecard : Array.isArray(review?.review?.scorecard) ? review.review.scorecard : [];
  if (sc.length !== 5) return null;
  let s = 0;
  for (const x of sc) { const v = String(x?.verdict); if (v === "hit") s += 1; else if (v === "partial") s += 0.5; else if (v !== "missed") return null; }
  return s;
}

/** Persist a month per rep; lock it once the month has ended. */
export async function snapshotMonth(db: SupabaseClient, month: string): Promise<{ reps: number; locked: boolean }> {
  const r = await computeRepKpis(db, month);
  const locked = monthBounds(month).end <= laToday();
  const rows = r.reps.map((x) => ({ rep_id: x.repId, month: `${month}-01`, data: x, locked, computed_at: new Date().toISOString() }));
  if (rows.length) await db.from("rep_kpi_monthly").upsert(rows, { onConflict: "rep_id,month" });
  return { reps: rows.length, locked };
}
