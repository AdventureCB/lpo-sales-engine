import type { SupabaseClient } from "@supabase/supabase-js";
import { laToday } from "./engagement";
import { monthBounds } from "./kpi";
import { scoreboardReps } from "./scoreboard-reps";
import { computeLeadCost } from "./lead-cost";

/**
 * Company goals → unit plan → leads → spend → forecast (Kyle 12/8).
 *
 * Plan:      revenue goal (green) and minimum (yellow) from the Revenue page →
 *            × camper share of revenue → ÷ average camper sale = unit target →
 *            − decentralized % − no-touch % = units the reps must sell → per-rep.
 * Leads:     lead→sale conversion from MATURE cohorts (≥ 90 days old, hot list &
 *            existing customers excluded) + the lag curve (share of sales by
 *            month offset 0/1/2/3+). This month's rep units come from leads
 *            created this month (offset 0) and the open pipeline from earlier
 *            months; leads needed = what the new-lead term must supply.
 * Spend:     blended cost per new lead (ad spend ÷ all new leads, 30d) and
 *            channel CPL where attribution exists.
 * Forecast:  Monte Carlo over the rest of the month: per-rep conversions
 *            (Poisson on expectations, capped by capacity), non-rep camper
 *            sales, price variance, non-camper revenue — P(goal), P(min),
 *            percentiles, and the same under ±rep scenarios.
 */

export interface Goals { month: string; revenueGoalCents: number | null; revenueMinCents: number | null; camperShare: number | null; avgPriceCents: number | null; decentralizedPct: number; noTouchPct: number; repUnits: Record<string, number>; goalSource: string | null; notes: string | null }
export interface Inferred {
  camperShare: number; camperShareMonths: { m: string; share: number }[];
  avgPriceCents: number; avgPriceMonths: { m: string; avg: number; n: number }[];
  nonRepShare: number; nonRepMonths: { m: string; sales: number; nonRep: number }[];
  conversion: number; matureLeads: number; matureWins: number;
  // Monthly cohorts (lead-creation month): sales so far, and the lag-curve projection of where each will finish.
  cohorts: { m: string; leads: number; wins: number; rate: number; ageDays: number; maturity: number; projectedRate: number; projectedWins: number; mature: boolean; inWindow: boolean }[];
  conversionWindow: { from: string; to: string; leads: number; projectedWins: number }; // what the headline conversion is built from
  medianDaysToBuy: number | null;
  lagShares: number[]; // sales by month offset 0,1,2,3+
  lagDays: { d: number; f: number }[]; // cumulative share of eventual sales by days since lead
  // Per source over the conversion window: maturity-adjusted like the cohorts. p is null when the source is
  // too new to rate (not enough lead-days of maturity) — shown as "too new", never the team rate.
  sourceMix: { source: string; leads: number; won: number; p: number | null; share: number; avgAgeDays: number; maturity: number }[];
  reps: { repId: string; name: string; pd: number | null; leads: number; won: number; p: number; maxUnitsMonth: number; avgUnitsMonth: number; leadsPerMonth: number; routingShare: number | null }[];
  nonCamperMonthlyCents: number; nonCamperSdCents: number;
  nonRepUnitsMonthly: number;
  leadsPerDay: number; // last 30 days, qualifying sources
  cpl: { blendedCents: number | null; channels: { channel: string; cplCents: number | null; spendCents: number; leads: number }[]; spend30Cents: number; newDeals30: number };
}
export interface Actuals { month: string; asOf: string; daysInMonth: number; dayOfMonth: number; revenueMtdCents: number; camperRevenueMtdCents: number; unitsMtd: number; repUnitsMtd: Record<string, number>; nonRepUnitsMtd: number; leadsMtd: number; spendMtdCents: number; openPipeline: { repId: string | null; ageDays: number; source: string | null }[] }

/** PostgREST caps a response at 1000 rows — page through with range(). */
async function fetchAll<T>(q: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: any }>, page = 1000, max = 50_000): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; from < max; from += page) {
    const { data, error } = await q(from, from + page - 1);
    if (error) throw new Error(error.message ?? String(error));
    out.push(...(data ?? []));
    if (!data || data.length < page) break;
  }
  return out;
}
const QUALIFYING_SQL_EXCLUDE = (ds: string | null, title: string) => !(ds ?? "").toLowerCase().includes("hot list") && !/^hot list import/i.test(title) && (ds ?? "") !== "Existing customer";
const monthAdd = (m: string, n: number) => { const [y, mo] = m.split("-").map(Number); return new Date(Date.UTC(y, mo - 1 + n, 1)).toISOString().slice(0, 7); };
const laMonth = (iso: string) => new Date(iso).toLocaleDateString("en-CA", { timeZone: "America/Los_Angeles" }).slice(0, 7);
const laDate = (iso: string) => new Date(iso).toLocaleDateString("en-CA", { timeZone: "America/Los_Angeles" });
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
const mean = (xs: number[]) => (xs.length ? sum(xs) / xs.length : 0);
const sd = (xs: number[]) => { if (xs.length < 2) return 0; const m = mean(xs); return Math.sqrt(sum(xs.map((x) => (x - m) ** 2)) / (xs.length - 1)); };

export async function loadGoals(db: SupabaseClient, month: string): Promise<Goals> {
  const { data } = await db.from("company_goals").select("*").eq("month", `${month}-01`).maybeSingle();
  return {
    month, revenueGoalCents: data?.revenue_goal_cents != null ? Number(data.revenue_goal_cents) : null, revenueMinCents: data?.revenue_min_cents != null ? Number(data.revenue_min_cents) : null,
    camperShare: data?.camper_share != null ? Number(data.camper_share) : null, avgPriceCents: data?.avg_price_cents ?? null,
    decentralizedPct: Number(data?.decentralized_pct ?? 0), noTouchPct: Number(data?.no_touch_pct ?? 0), repUnits: (data?.rep_units as Record<string, number>) ?? {},
    goalSource: data?.goal_source ?? null, notes: data?.notes ?? null,
  };
}

/** Everything the model learns from history, as of `month` (uses full months before it). */
export async function inferDefaults(db: SupabaseClient, month: string): Promise<Inferred> {
  const m0 = `${month}-01`;
  const { startIso } = monthBounds(month);
  const sixAgo = monthBounds(monthAdd(month, -6)).startIso, threeAgo = monthBounds(monthAdd(month, -3)).startIso, nineAgo = monthBounds(monthAdd(month, -9)).startIso;
  const roster = await scoreboardReps(db);
  const [{ data: repRows }, { data: rw }] = await Promise.all([
    db.from("reps").select("id, name, pipedrive_user_id").in("id", roster.map((r) => r.id)),
    db.from("routing_weights").select("pipedrive_user_id, share, computed_on").order("computed_on", { ascending: false }).limit(50),
  ]);
  const latestRw = rw?.[0]?.computed_on;
  const routingShare = new Map((rw ?? []).filter((w) => w.computed_on === latestRw).map((w) => [Number(w.pipedrive_user_id), Number(w.share)]));

  const nowIso = new Date().toISOString();
  const [{ data: lines }, camperOrders, deals, wonAll, cost] = await Promise.all([
    db.rpc("forecast_revenue_split", { p_from: sixAgo, p_to: startIso }),
    fetchAll<any>((f, t) => db.from("shop_orders").select("customer_email, created_at, total_cents").eq("test", false).is("cancelled_at", null).gte("total_cents", 500000).gte("created_at", sixAgo).lt("created_at", startIso).order("created_at").range(f, t)),
    // Leads through NOW (run-rate + source mix need the current month too); cohort maths restricts itself to mature ones.
    fetchAll<any>((f, t) => db.from("crm_deals").select("id, status, created_at, pd_add_time, sold_at, won_at, owner_pipedrive_id, title, deal_sources ( name )").gte("created_at", nineAgo).lte("created_at", nowIso).order("created_at").range(f, t)),
    fetchAll<any>((f, t) => db.from("crm_deals").select("id, owner_pipedrive_id, sold_at, won_at, value_cents, contact_id, crm_contacts ( emails )").eq("status", "won").or(`sold_at.gte.${sixAgo},and(sold_at.is.null,won_at.gte.${sixAgo})`).order("id").range(f, t)),
    computeLeadCost(db, 30).catch(() => null),
  ]);

  // Camper share of revenue + non-camper revenue, by month (RPC returns per-month camper/deposit/other net).
  const split = ((lines ?? []) as any[]).map((r) => ({ m: String(r.m), camper: Number(r.camper_net ?? 0) + Number(r.deposit_net ?? 0), other: Number(r.other_net ?? 0), total: Number(r.total_net ?? 0) })).filter((r) => r.total > 0 && r.m < month);
  const camperShareMonths = split.map((r) => ({ m: r.m, share: r.camper / r.total }));
  // Median of the monthly shares: a product launch month (Oct 2026 heater → 69%) can't drag the plan.
  const sharesSorted = camperShareMonths.map((x) => x.share).sort((a, b) => a - b);
  const camperShare = sharesSorted.length ? sharesSorted[Math.floor(sharesSorted.length / 2)] : 0.93;
  const nonCamper = split.map((r) => r.other);
  const nonCamperMonthlyCents = Math.round(mean(nonCamper)), nonCamperSdCents = Math.round(sd(nonCamper));

  // Average camper sale: a customer's qualifying orders in a month = one sale.
  const byCust = new Map<string, { m: string; total: number }>();
  for (const o of camperOrders) { const k = `${(o.customer_email ?? "").toLowerCase()}|${laMonth(o.created_at)}`; const cur = byCust.get(k) ?? { m: laMonth(o.created_at), total: 0 }; cur.total += Number(o.total_cents); byCust.set(k, cur); }
  const salesByMonth = new Map<string, number[]>();
  for (const s of byCust.values()) (salesByMonth.get(s.m) ?? salesByMonth.set(s.m, []).get(s.m)!).push(s.total);
  const avgPriceMonths = [...salesByMonth.entries()].sort().map(([m, xs]) => ({ m, avg: Math.round(mean(xs)), n: xs.length }));
  const recentSales = [...salesByMonth.entries()].filter(([m]) => m >= monthAdd(month, -3).slice(0, 7)).flatMap(([, xs]) => xs);
  const avgPriceCents = Math.round(mean(recentSales.length ? recentSales : [...salesByMonth.values()].flat())) || 1_250_000;
  const priceSdLog = recentSales.length > 5 ? sd(recentSales.map((x) => Math.log(x))) : 0.25;

  // Non-rep camper sales: Shopify sales whose customer has no won deal with a rep owner.
  const wonEmails = new Set<string>();
  for (const d of wonAll as any[]) for (const e of (d.crm_contacts?.emails ?? []) as any[]) if (e?.value) wonEmails.add(String(e.value).toLowerCase());
  const nonRepByMonth = new Map<string, { sales: number; nonRep: number }>();
  for (const [k] of byCust) { const [em, m] = k.split("|"); const cur = nonRepByMonth.get(m) ?? { sales: 0, nonRep: 0 }; cur.sales++; if (!wonEmails.has(em)) cur.nonRep++; nonRepByMonth.set(m, cur); }
  const nonRepMonths = [...nonRepByMonth.entries()].sort().map(([m, v]) => ({ m, ...v }));
  // Recent three months carry the forecast (the CRM caught far more sales from September on).
  const nonRepRecent = nonRepMonths.slice(-3);
  const nonRepShare = nonRepRecent.length ? sum(nonRepRecent.map((x) => x.nonRep)) / Math.max(1, sum(nonRepRecent.map((x) => x.sales))) : 0.1;
  const nonRepUnitsMonthly = mean(nonRepRecent.map((x) => x.nonRep));

  // Conversion + lag from mature cohorts (created ≥ 90 days before month start).
  const qual = (deals as any[]).filter((d) => QUALIFYING_SQL_EXCLUDE(d.deal_sources?.name ?? null, d.title ?? "")).map((d) => ({ ...d, created: d.pd_add_time ?? d.created_at, sold: d.sold_at ?? d.won_at }));
  const matureCut = Date.parse(startIso) - 90 * 86_400_000;
  const mature = qual.filter((d) => Date.parse(d.created) < matureCut);
  const matureWins = mature.filter((d) => d.status === "won" && d.sold);
  const conversionMature = mature.length ? matureWins.length / mature.length : 0.05;
  const offsets = [0, 0, 0, 0];
  const lagDaysRaw: number[] = [];
  for (const w of matureWins) {
    const off = (Number(laMonth(w.sold).slice(0, 4)) * 12 + Number(laMonth(w.sold).slice(5))) - (Number(laMonth(w.created).slice(0, 4)) * 12 + Number(laMonth(w.created).slice(5)));
    offsets[Math.min(3, Math.max(0, off))]++;
    lagDaysRaw.push(Math.max(0, (Date.parse(w.sold) - Date.parse(w.created)) / 86_400_000));
  }
  const lagShares = matureWins.length ? offsets.map((n) => n / matureWins.length) : [0.5, 0.29, 0.1, 0.11];
  const lagDays = [3, 7, 14, 21, 30, 45, 60, 90, 120, 180].map((d) => ({ d, f: matureWins.length ? lagDaysRaw.filter((x) => x <= d).length / matureWins.length : Math.min(1, d / 60) }));
  const sortedLag = [...lagDaysRaw].sort((a, b) => a - b);
  const medianDaysToBuy = sortedLag.length ? Math.round(sortedLag[Math.floor(sortedLag.length / 2)]) : null;
  const F = (days: number) => { if (days <= 0) return 0; let prev = { d: 0, f: 0 }; for (const p of lagDays) { if (days <= p.d) return prev.f + (p.f - prev.f) * ((days - prev.d) / (p.d - prev.d)); prev = p; } return 1; };
  // Cohorts by lead month, maturity-adjusted: projected final rate = rate so far ÷ F(cohort age at its midpoint).
  const asOfMs = Math.min(Date.now(), Date.parse(startIso) + 31 * 86_400_000);
  const byCohort = new Map<string, { leads: number; wins: number; createdMs: number[] }>();
  for (const d of qual) { const m = laMonth(d.created); const c = byCohort.get(m) ?? { leads: 0, wins: 0, createdMs: [] }; c.leads++; if (d.status === "won" && d.sold) c.wins++; c.createdMs.push(Date.parse(d.created)); byCohort.set(m, c); }
  const windowFrom = monthAdd(month, -6), windowTo = monthAdd(month, -1);
  const cohorts = [...byCohort.entries()].sort().filter(([m]) => m < month).map(([m, c]) => {
    const mid = c.createdMs.length ? c.createdMs.reduce((a, b) => a + b, 0) / c.createdMs.length : Date.parse(`${m}-15T12:00:00Z`);
    const ageDays = Math.max(0, (asOfMs - mid) / 86_400_000);
    const maturity = Math.max(0.15, F(ageDays)); // never divide by a sliver
    const rate = c.leads ? c.wins / c.leads : 0;
    const projectedRate = Math.min(1, rate / maturity);
    return { m, leads: c.leads, wins: c.wins, rate, ageDays: Math.round(ageDays), maturity, projectedRate, projectedWins: projectedRate * c.leads, mature: ageDays >= 90, inWindow: m >= windowFrom && m <= windowTo && ageDays >= 30 };
  });
  const win = cohorts.filter((c) => c.inWindow);
  const winLeads = sum(win.map((c) => c.leads)), winProj = sum(win.map((c) => c.projectedWins));
  const conversionWindow = { from: windowFrom, to: windowTo, leads: winLeads, projectedWins: winProj };
  // Headline conversion: lead-weighted, maturity-adjusted rate over the last six lead months (the current process), else the long-run mature rate.
  const conversion = winLeads >= 200 ? winProj / winLeads : conversionMature;
  // Source mix (last 6 months of qualifying leads) with per-source conversion from mature leads.
  const recentQual = qual.filter((d) => Date.parse(d.created) >= Date.parse(sixAgo) && Date.parse(d.created) < Date.parse(startIso));
  const bySrc = new Map<string, { leads: number; won: number; projWins: number; matSum: number; ageSum: number }>();
  for (const d of recentQual) {
    const s = d.deal_sources?.name ?? "(none)";
    const c = bySrc.get(s) ?? { leads: 0, won: 0, projWins: 0, matSum: 0, ageSum: 0 };
    const age = Math.max(0, (asOfMs - Date.parse(d.created)) / 86_400_000);
    const mat = Math.max(0.15, F(age));
    c.leads++; c.matSum += mat; c.ageSum += age;
    if (d.status === "won" && d.sold) { c.won++; c.projWins += 1 / mat; }
    bySrc.set(s, c);
  }
  const sourceMix = [...bySrc.entries()].map(([source, c]) => ({
    source, leads: c.leads, won: c.won, share: recentQual.length ? c.leads / recentQual.length : 0,
    avgAgeDays: Math.round(c.ageSum / Math.max(1, c.leads)), maturity: c.matSum / Math.max(1, c.leads),
    // Rate only once the source has ≥ 25 "mature-equivalent" leads AND its leads are on average ≥ 70% through the
    // buying curve (~4 weeks); otherwise it is too new to say and the chip shows the raw count instead.
    p: c.matSum >= 25 && c.matSum / Math.max(1, c.leads) >= 0.7 ? Math.min(1, c.projWins / c.leads) : null,
  })).sort((a, b) => b.leads - a.leads);
  // Per rep: conversion on their mature leads, capacity from months with sales.
  const unitsByRepMonth = new Map<string, Map<string, number>>();
  for (const d of wonAll as any[]) { const pd = String(d.owner_pipedrive_id ?? ""); const m = laMonth(d.sold_at ?? d.won_at); if (m >= month) continue; const mm = unitsByRepMonth.get(pd) ?? new Map(); mm.set(m, (mm.get(m) ?? 0) + 1); unitsByRepMonth.set(pd, mm); }
  const reps = (repRows ?? []).map((r) => {
    const pd = r.pipedrive_user_id;
    const mine = mature.filter((d) => d.owner_pipedrive_id === pd);
    const won = mine.filter((d) => d.status === "won").length;
    const months = [...(unitsByRepMonth.get(String(pd)) ?? new Map()).values()] as number[];
    const myRecent = recentQual.filter((d) => d.owner_pipedrive_id === pd);
    // Rep conversion the same way: their last six lead months, maturity-adjusted per cohort.
    let myProj = 0, myLeads = 0;
    for (const d of myRecent) { const m = laMonth(d.created); const c = cohorts.find((x) => x.m === m); if (!c || !c.inWindow) continue; myLeads++; if (d.status === "won" && d.sold) myProj += 1 / c.maturity; }
    const pRep = myLeads >= 40 ? Math.min(1, myProj / myLeads) : mine.length >= 40 ? won / mine.length : conversion;
    return { repId: r.id, name: r.name, pd, leads: myLeads || mine.length, won: myLeads ? Math.round(myProj) : won, p: pRep, maxUnitsMonth: months.length ? Math.max(...months) : 0, avgUnitsMonth: months.length ? mean(months) : 0, leadsPerMonth: myRecent.length / 6, routingShare: routingShare.get(Number(pd)) ?? null };
  });
  const nowMs = Date.now();
  const last30 = qual.filter((d) => Date.parse(d.created) >= nowMs - 30 * 86_400_000 && Date.parse(d.created) <= nowMs).length;
  const leadsPerDay = last30 / 30;
  const channels = (cost?.channels ?? []).map((c) => ({ channel: c.channel, cplCents: c.cplCents, spendCents: c.spendCents, leads: c.leads }));
  // Blended CPL on QUALIFYING leads (hot list imports and existing customers aren't bought leads).
  const blendedCents = cost && last30 > 0 ? Math.round(cost.totals.spendCents / last30) : cost?.totals.blendedCacCents ?? null;
  return {
    camperShare, camperShareMonths, avgPriceCents, avgPriceMonths, nonRepShare, nonRepMonths, conversion, matureLeads: mature.length, matureWins: matureWins.length,
    lagShares, lagDays, sourceMix, reps, nonCamperMonthlyCents, nonCamperSdCents, nonRepUnitsMonthly, leadsPerDay,
    cohorts, conversionWindow, medianDaysToBuy,
    cpl: { blendedCents, channels, spend30Cents: cost?.totals.spendCents ?? 0, newDeals30: last30 },
    ...({ priceSdLog } as any),
  };
}

/** What has actually happened in `month` so far. */
export async function loadActuals(db: SupabaseClient, month: string): Promise<Actuals> {
  const { startIso, endIso, end } = monthBounds(month);
  const today = laToday();
  const asOf = end <= today ? end : today;
  const [y, m] = month.split("-").map(Number);
  const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const dayOfMonth = end <= today ? daysInMonth : Number(today.slice(8, 10));
  const roster = await scoreboardReps(db);
  const { data: repRows } = await db.from("reps").select("id, pipedrive_user_id").in("id", roster.map((r) => r.id));
  const pdToRep = new Map((repRows ?? []).map((r) => [Number(r.pipedrive_user_id), r.id]));
  const [{ data: rev }, { data: won }, { data: leads }, { data: spend }, { data: open }] = await Promise.all([
    db.rpc("forecast_revenue_split", { p_from: startIso, p_to: endIso }),
    db.from("crm_deals").select("owner_pipedrive_id, sold_at, won_at").eq("status", "won").or(`and(sold_at.gte.${startIso},sold_at.lt.${endIso}),and(sold_at.is.null,won_at.gte.${startIso},won_at.lt.${endIso})`).limit(2000),
    db.from("crm_deals").select("id, title, created_at, pd_add_time, deal_sources ( name )").gte("created_at", startIso).lt("created_at", endIso).limit(5000),
    db.from("ad_spend").select("spend_cents").gte("day", `${month}-01`).lt("day", `${monthAdd(month, 1)}-01`),
    fetchAll<any>((f, t) => db.from("crm_deals").select("id, title, created_at, pd_add_time, owner_pipedrive_id, deal_sources ( name )").eq("status", "open").gte("created_at", monthBounds(monthAdd(month, -4)).startIso).lt("created_at", endIso).order("created_at").range(f, t)).then((data) => ({ data })),
  ]);
  const r0 = ((rev ?? []) as any[])[0] ?? {};
  const camperRev = Number(r0.camper_net ?? 0) + Number(r0.deposit_net ?? 0);
  const repUnitsMtd: Record<string, number> = {};
  let nonRep = 0;
  for (const w of (won ?? []) as any[]) { const rid = pdToRep.get(Number(w.owner_pipedrive_id)); if (rid) repUnitsMtd[rid] = (repUnitsMtd[rid] ?? 0) + 1; else nonRep++; }
  const leadsMtd = ((leads ?? []) as any[]).filter((d) => QUALIFYING_SQL_EXCLUDE(d.deal_sources?.name ?? null, d.title ?? "")).length;
  const nowMs = Math.min(Date.now(), Date.parse(endIso));
  const openPipeline = ((open ?? []) as any[]).filter((d) => QUALIFYING_SQL_EXCLUDE(d.deal_sources?.name ?? null, d.title ?? "")).map((d) => ({ repId: pdToRep.get(Number(d.owner_pipedrive_id)) ?? null, ageDays: Math.max(0, (nowMs - Date.parse(d.pd_add_time ?? d.created_at)) / 86_400_000), source: d.deal_sources?.name ?? null }));
  return { month, asOf, daysInMonth, dayOfMonth, revenueMtdCents: Number(r0.total_net ?? 0), camperRevenueMtdCents: camperRev, unitsMtd: (won ?? []).length, repUnitsMtd, nonRepUnitsMtd: nonRep, leadsMtd, spendMtdCents: sum((spend ?? []).map((s) => Number(s.spend_cents))), openPipeline };
}

// ── Plan ──────────────────────────────────────────────────────────────────────
export function buildPlan(g: Goals, inf: Inferred) {
  const camperShare = g.camperShare ?? inf.camperShare;
  const price = g.avgPriceCents ?? inf.avgPriceCents;
  // Whole units: you can't sell a fraction, so targets round UP (Kyle 12/8).
  const units = (rev: number | null) => (rev == null || !price ? null : Math.ceil((rev * camperShare) / price));
  const goalUnits = units(g.revenueGoalCents), minUnits = units(g.revenueMinCents);
  const decentralizedUnits = goalUnits == null ? null : Math.round(goalUnits * g.decentralizedPct);
  const noTouchUnits = goalUnits == null ? null : Math.round(goalUnits * g.noTouchPct);
  const repUnitsGoal = goalUnits == null ? null : Math.max(0, goalUnits - (decentralizedUnits ?? 0) - (noTouchUnits ?? 0));
  const repUnitsMin = minUnits == null ? null : Math.max(0, minUnits - Math.round(minUnits * g.decentralizedPct) - Math.round(minUnits * g.noTouchPct));
  const assigned = sum(Object.values(g.repUnits).map(Number));
  return {
    camperShare, price, camperRevenueGoal: g.revenueGoalCents == null ? null : g.revenueGoalCents * camperShare, otherRevenueGoal: g.revenueGoalCents == null ? null : g.revenueGoalCents * (1 - camperShare),
    goalUnits, minUnits, decentralizedUnits, noTouchUnits,
    repUnitsGoal, repUnitsMin, assigned, unassigned: repUnitsGoal == null ? null : repUnitsGoal - assigned,
  };
}

// ── Leads ─────────────────────────────────────────────────────────────────────
/** F(days): cumulative share of eventual sales that have happened by `days` after lead creation (piecewise from lagDays). */
export function lagF(inf: Inferred, days: number): number {
  if (days <= 0) return 0;
  let prev = { d: 0, f: 0 };
  for (const p of inf.lagDays) { if (days <= p.d) return prev.f + (p.f - prev.f) * ((days - prev.d) / (p.d - prev.d)); prev = p; }
  return 1;
}
/** Expected units from the open pipeline in the window [now, now+remainingDays], per rep. */
export function pipelineExpectation(inf: Inferred, act: Actuals, remainingDays: number, repP: (repId: string | null) => number): { total: number; byRep: Record<string, number> } {
  const byRep: Record<string, number> = {};
  let total = 0;
  for (const d of act.openPipeline) {
    const p = repP(d.repId);
    const already = p * lagF(inf, d.ageDays);
    const within = p * lagF(inf, d.ageDays + remainingDays);
    const e = Math.max(0, (within - already) / Math.max(0.01, 1 - already)); // conditional on not yet converted
    total += e;
    if (d.repId) byRep[d.repId] = (byRep[d.repId] ?? 0) + e;
  }
  return { total, byRep };
}
/** Share of a new lead's eventual sale that lands within `remainingDays` if leads arrive uniformly over those days. */
export function newLeadInMonthShare(inf: Inferred, remainingDays: number): number {
  if (remainingDays <= 0) return 0;
  let acc = 0;
  const n = Math.max(1, Math.round(remainingDays));
  for (let t = 0; t < n; t++) acc += lagF(inf, remainingDays - t - 0.5);
  return acc / n;
}

// ── Monte Carlo ───────────────────────────────────────────────────────────────
function rng(seed: number) { let s = seed >>> 0; return () => { s = (s * 1664525 + 1013904223) >>> 0; return (s + 0.5) / 4294967296; }; }
function poisson(l: number, u: () => number): number { if (l <= 0) return 0; if (l > 30) { const z = normal(u); return Math.max(0, Math.round(l + Math.sqrt(l) * z)); } let L = Math.exp(-l), k = 0, p = 1; do { k++; p *= u(); } while (p > L); return k - 1; }
function normal(u: () => number): number { const a = u(), b = u(); return Math.sqrt(-2 * Math.log(a)) * Math.cos(2 * Math.PI * b); }

export interface Scenario { addReps: number; removeRepIds: string[]; leadsPerDayOverride?: number | null; label?: string }
export interface ForecastResult {
  label: string; sims: number; pGoal: number | null; pMin: number | null; revenueP10: number; revenueP50: number; revenueP90: number; unitsP50: number; expectedRepUnits: number; expectedNonRepUnits: number;
  expectedPipelineUnits: number; expectedNewLeadUnits: number; leadsExpected: number; leadsNeeded: number | null; capacityUnits: number; capacityBound: boolean; repCount: number;
  perRep: { repId: string | null; name: string; p: number; expectedUnits: number; capacityRemaining: number; leadsShare: number }[];
}

export function forecastMonth(g: Goals, inf: Inferred, act: Actuals, plan: ReturnType<typeof buildPlan>, sc: Scenario, sims = 4000): ForecastResult {
  const remaining = Math.max(0, act.daysInMonth - act.dayOfMonth);
  const frac = remaining / act.daysInMonth;
  const u = rng(1234567 + sc.addReps * 97 + sc.removeRepIds.length * 13);
  const active = inf.reps.filter((r) => !sc.removeRepIds.includes(r.repId));
  const teamP = inf.conversion;
  const teamCap = mean(inf.reps.map((r) => r.maxUnitsMonth).filter((x) => x > 0)) || 10;
  const nAll = Math.max(1, active.length + sc.addReps);
  const roster = [
    ...active.map((r) => ({ repId: r.repId as string | null, name: r.name, p: r.p, cap: Math.max(r.maxUnitsMonth, r.avgUnitsMonth * 1.3, 3), w: r.routingShare ?? 1 / nAll })),
    ...Array.from({ length: sc.addReps }, (_, i) => ({ repId: null as string | null, name: `New rep ${i + 1}`, p: teamP * 0.7, cap: teamCap * 0.6, w: 1 / nAll })), // a new hire ramps: 70% conversion, 60% capacity, an equal slice of leads
  ];
  const n = Math.max(1, roster.length);
  // Lead split follows the routing shares (weighted round-robin), renormalized over whoever is on the team in this scenario.
  const wTot = sum(roster.map((r) => r.w)) || 1;
  const shareOf = (r: { w: number }) => r.w / wTot;
  const leadsPerDay = sc.leadsPerDayOverride ?? inf.leadsPerDay;
  const leadsExpected = leadsPerDay * remaining;
  const repP = (repId: string | null) => roster.find((r) => r.repId === repId)?.p ?? teamP;
  // Pipeline of a removed rep is redistributed: its leads convert at the team rate for the survivors.
  const pipe = pipelineExpectation(inf, act, remaining, (rid) => (rid && sc.removeRepIds.includes(rid) ? teamP : repP(rid)));
  const shareNew = newLeadInMonthShare(inf, remaining);
  const perRep = roster.map((r) => {
    const mtd = r.repId ? act.repUnitsMtd[r.repId] ?? 0 : 0;
    const capRemaining = Math.max(0, r.cap * frac - Math.max(0, mtd - r.cap * (1 - frac)));
    const fromPipe = r.repId ? pipe.byRep[r.repId] ?? 0 : 0;
    const fromNew = leadsExpected * shareOf(r) * r.p * shareNew;
    const removedPipeShare = sc.removeRepIds.length ? sum(sc.removeRepIds.map((id) => pipe.byRep[id] ?? 0)) * shareOf(r) : 0;
    const expected = Math.min(capRemaining, fromPipe + fromNew + removedPipeShare);
    return { repId: r.repId, name: r.name, p: r.p, expectedUnits: expected, capacityRemaining: capRemaining, leadsShare: shareOf(r), rawExpected: fromPipe + fromNew + removedPipeShare };
  });
  const expectedRepUnits = sum(perRep.map((r) => r.expectedUnits));
  const capacityUnits = sum(perRep.map((r) => r.capacityRemaining));
  const capacityBound = sum(perRep.map((r) => r.rawExpected)) > capacityUnits * 0.95;
  const expectedNonRepUnits = inf.nonRepUnitsMonthly * frac;
  const price = plan.price;
  const priceSdLog = (inf as any).priceSdLog ?? 0.25;
  const otherRemaining = inf.nonCamperMonthlyCents * frac, otherSd = inf.nonCamperSdCents * Math.sqrt(frac);
  const revs: number[] = [], units: number[] = [];
  for (let i = 0; i < sims; i++) {
    let uRep = 0;
    for (const r of perRep) uRep += Math.min(Math.round(r.capacityRemaining + 0.999), poisson(r.expectedUnits, u));
    const uNon = poisson(expectedNonRepUnits, u);
    const total = uRep + uNon;
    let camperRev = 0;
    for (let k = 0; k < total; k++) camperRev += price * Math.exp(priceSdLog * normal(u) - (priceSdLog * priceSdLog) / 2);
    const other = Math.max(0, otherRemaining + otherSd * normal(u));
    revs.push(act.revenueMtdCents + camperRev + other);
    units.push(act.unitsMtd + total);
  }
  revs.sort((a, b) => a - b); units.sort((a, b) => a - b);
  const q = (xs: number[], p: number) => xs[Math.min(xs.length - 1, Math.floor(p * xs.length))];
  const pGoal = g.revenueGoalCents == null ? null : revs.filter((r) => r >= g.revenueGoalCents!).length / sims;
  const pMin = g.revenueMinCents == null ? null : revs.filter((r) => r >= g.revenueMinCents!).length / sims;
  // Leads needed: what the new-lead term must supply for the rep unit target this month.
  const repTarget = plan.repUnitsGoal;
  const repMtd = sum(Object.values(act.repUnitsMtd));
  const avgP = sum(roster.map((r) => r.p * shareOf(r))); // lead-weighted team conversion
  const gap = repTarget == null ? null : Math.max(0, repTarget - repMtd - pipe.total);
  const leadsNeeded = gap == null ? null : avgP * shareNew > 0 ? Math.ceil(gap / (avgP * shareNew)) : null;
  return {
    label: sc.label ?? "Current team", sims, pGoal, pMin, revenueP10: q(revs, 0.1), revenueP50: q(revs, 0.5), revenueP90: q(revs, 0.9), unitsP50: q(units, 0.5),
    expectedRepUnits, expectedNonRepUnits, expectedPipelineUnits: pipe.total, expectedNewLeadUnits: sum(perRep.map((r) => leadsExpected * r.leadsShare * r.p * shareNew)), leadsExpected, leadsNeeded, capacityUnits, capacityBound, repCount: n,
    perRep: perRep.map(({ rawExpected: _r, ...rest }) => rest),
  };
}

/** Leads this month must also feed next month: the offset-1 share of next month's rep units. */
export function nextMonthLeadNeed(nextRepUnits: number | null, inf: Inferred): number | null {
  if (nextRepUnits == null) return null;
  const s1 = inf.lagShares[1] ?? 0.29;
  return Math.ceil((nextRepUnits * s1) / Math.max(0.005, inf.conversion));
}
