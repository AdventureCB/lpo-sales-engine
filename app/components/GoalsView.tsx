"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";

/**
 * Goals & Forecast (admin, Kyle 12/8): revenue goal → camper units → channel
 * split → rep targets; leads needed and whether the pipeline supports the
 * month; spend at current CPL; Monte Carlo forecast with ±rep / ±lead scenarios.
 */
type Status = "ok" | "warn" | "bad" | "na";
interface Data {
  month: string; asOf: string;
  goals: { revenueGoalCents: number | null; revenueMinCents: number | null; camperShare: number | null; avgPriceCents: number | null; decentralizedPct: number; noTouchPct: number; repUnits: Record<string, number>; goalSource: string | null; notes: string | null };
  inferred: any; plan: any; actuals: any; leads: any; spend: any; pace: any; forecast: Forecast; scenarios?: Forecast[];
}
interface Forecast { label: string; pGoal: number | null; pMin: number | null; revenueP10: number; revenueP50: number; revenueP90: number; unitsP50: number; expectedRepUnits: number; expectedNonRepUnits: number; expectedPipelineUnits: number; expectedNewLeadUnits: number; leadsExpected: number; leadsNeeded: number | null; capacityUnits: number; capacityBound: boolean; repCount: number; perRep: { repId: string | null; name: string; p: number; expectedUnits: number; capacityRemaining: number }[] }

const usd = (c: number | null | undefined, k = false) => (c == null ? "—" : k ? `$${Math.round(c / 100_000)}k` : `$${Math.round(c / 100).toLocaleString()}`);
const pct = (v: number | null | undefined, d = 0) => (v == null ? "—" : `${(v * 100).toFixed(d)}%`);
const n1 = (v: number | null | undefined, d = 1) => (v == null ? "—" : v.toFixed(d));
const monthLabel = (m: string) => new Date(`${m}-01T12:00:00Z`).toLocaleDateString([], { month: "long", year: "numeric", timeZone: "UTC" });
const shiftMonth = (m: string, n: number) => { const [y, mo] = m.split("-").map(Number); return new Date(Date.UTC(y, mo - 1 + n, 1)).toISOString().slice(0, 7); };
const inmonthShareSafe = (v: number | null) => (v == null || !Number.isFinite(v) ? null : Math.min(1, Math.max(0, v)));
const probColor = (p: number | null) => (p == null ? "var(--text-3)" : p >= 0.7 ? "var(--good)" : p >= 0.4 ? "var(--warn)" : "var(--crit)");

export function GoalsView() {
  const [month, setMonth] = useState(() => new Date().toLocaleDateString("en-CA", { timeZone: "America/Los_Angeles" }).slice(0, 7));
  const [data, setData] = useState<Data | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState<Record<string, string>>({});
  const [repUnits, setRepUnits] = useState<Record<string, string>>({});
  const [custom, setCustom] = useState({ addReps: 0, removeRepIds: [] as string[], leadsPct: 100 });
  const [customResult, setCustomResult] = useState<Forecast | null>(null);

  const load = useCallback(() => {
    setErr(null);
    fetch(`/api/admin/goals?month=${month}`).then(async (r) => { const d = await r.json(); if (!r.ok) throw new Error(d.error ?? `HTTP ${r.status}`); return d; })
      .then((d: Data) => { setData(d); setForm({}); setRepUnits(Object.fromEntries(Object.entries(d.goals.repUnits).map(([k, v]) => [k, String(v)]))); setCustomResult(null); })
      .catch((e) => setErr(e.message));
  }, [month]);
  useEffect(() => { setData(null); void load(); }, [load]);

  const post = async (body: Record<string, unknown>) => { setBusy(true); const r = await fetch("/api/admin/goals", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ month, ...body }) }).then((x) => x.json()).catch(() => ({ error: "network" })); setBusy(false); if (r.error) setErr(r.error); return r; };
  const saveGoals = async () => {
    const g: Record<string, unknown> = {};
    const dollars = (s: string) => (s.trim() === "" ? null : Math.round(Number(s.replace(/[^0-9.]/g, "")) * 100));
    const pctv = (s: string) => (s.trim() === "" ? null : Number(s.replace(/[^0-9.]/g, "")) / 100);
    if ("goal" in form) g.revenueGoalCents = dollars(form.goal);
    if ("min" in form) g.revenueMinCents = dollars(form.min);
    if ("share" in form) g.camperShare = pctv(form.share);
    if ("price" in form) g.avgPriceCents = dollars(form.price);
    if ("decentral" in form) g.decentralizedPct = pctv(form.decentral) ?? 0;
    if ("notouch" in form) g.noTouchPct = pctv(form.notouch) ?? 0;
    g.repUnits = Object.fromEntries(Object.entries(repUnits).map(([k, v]) => [k, Number(v) || 0]));
    await post({ goals: g }); void load();
  };
  const runCustom = async () => { const r = await post({ scenario: { addReps: custom.addReps, removeRepIds: custom.removeRepIds, leadsPerDayOverride: data ? data.inferred.leadsPerDay * (custom.leadsPct / 100) : null, label: "Custom" } }); if (r?.scenarios?.length) setCustomResult(r.scenarios[r.scenarios.length - 1]); else if (r?.forecast) setCustomResult(r.forecast); };

  const g = data?.goals, inf = data?.inferred, act = data?.actuals, L = data?.leads, S = data?.spend, F = data?.forecast;
  // Live plan: whatever is typed (or saved, or inferred) → whole units, same maths as lib/forecast buildPlan.
  const plan = (() => {
    if (!data || !g || !inf) return data?.plan;
    const dollars = (s: string | undefined, fallback: number | null) => (s === undefined ? fallback : s.trim() === "" ? null : Math.round(Number(s.replace(/[^0-9.]/g, "")) * 100));
    const pctv = (s: string | undefined, fallback: number) => (s === undefined ? fallback : s.trim() === "" ? 0 : Number(s.replace(/[^0-9.]/g, "")) / 100);
    const goal = dollars(form.goal, g.revenueGoalCents), min = dollars(form.min, g.revenueMinCents);
    const share = form.share === undefined ? (g.camperShare ?? inf.camperShare) : form.share.trim() === "" ? inf.camperShare : Number(form.share) / 100;
    const price = dollars(form.price, g.avgPriceCents) ?? inf.avgPriceCents;
    const dec = pctv(form.decentral, g.decentralizedPct), nt = pctv(form.notouch, g.noTouchPct);
    const units = (rev: number | null) => (rev == null || !price ? null : Math.ceil((rev * share) / price));
    const goalUnits = units(goal), minUnits = units(min);
    const decentralizedUnits = goalUnits == null ? null : Math.round(goalUnits * dec);
    const noTouchUnits = goalUnits == null ? null : Math.round(goalUnits * nt);
    const repUnitsGoal = goalUnits == null ? null : Math.max(0, goalUnits - (decentralizedUnits ?? 0) - (noTouchUnits ?? 0));
    const repUnitsMin = minUnits == null ? null : Math.max(0, minUnits - Math.round(minUnits * dec) - Math.round(minUnits * nt));
    return { camperShare: share, price, camperRevenueGoal: goal == null ? null : goal * share, otherRevenueGoal: goal == null ? null : goal * (1 - share), goalUnits, minUnits, decentralizedUnits, noTouchUnits, repUnitsGoal, repUnitsMin };
  })();
  const field = (key: string, current: string) => ({ value: form[key] ?? current, onChange: (e: React.ChangeEvent<HTMLInputElement>) => setForm((f) => ({ ...f, [key]: e.target.value })) });
  const dirty = Object.keys(form).length > 0 || (data ? JSON.stringify(Object.fromEntries(Object.entries(repUnits).map(([k, v]) => [k, Number(v) || 0]))) !== JSON.stringify(Object.fromEntries(Object.entries(data.goals.repUnits).map(([k, v]) => [k, Number(v) || 0]))) : false);
  const assignedUnits = Object.values(repUnits).reduce((a, v) => a + (Number(v) || 0), 0);

  return (
    <div>
      <div className="viewhead" style={{ alignItems: "center", gap: 12, flexWrap: "wrap" }}>
        <h1>🧭 Goals & Forecast</h1>
        <div style={{ display: "flex", gap: 6, alignItems: "center", marginLeft: "auto" }}>
          <button className="btn ghost" onClick={() => setMonth(shiftMonth(month, -1))}>‹</button>
          <b style={{ minWidth: 150, textAlign: "center" }}>{monthLabel(month)}</b>
          <button className="btn ghost" onClick={() => setMonth(shiftMonth(month, 1))}>›</button>
        </div>
      </div>
      <p className="viewsub">Revenue goal → camper units → who sells them → leads and spend needed → probability of getting there. Grey values are inferred from history; type over them to override.</p>
      {err && <p className="viewsub" style={{ color: "var(--crit)" }}>{err}</p>}
      {!data && !err && <p className="viewsub">Computing…</p>}
      {data && g && plan && F && L && S && act && inf && (
        <>
          {/* ── Headline */}
          <div className="goal-head">
            <div className="goal-stat"><div className="goal-k">Revenue MTD</div><div className="goal-v">{usd(act.revenueMtdCents)}</div><div className="goal-s">{pct(data.pace.revenuePctOfGoal)} of goal · day {act.dayOfMonth}/{act.daysInMonth} ({pct(data.pace.monthFraction)} of month)</div></div>
            <div className="goal-stat"><div className="goal-k">Forecast (P50)</div><div className="goal-v">{usd(F.revenueP50)}</div><div className="goal-s">P10 {usd(F.revenueP10, true)} · P90 {usd(F.revenueP90, true)}</div></div>
            <div className="goal-stat"><div className="goal-k">P(goal)</div><div className="goal-v" style={{ color: probColor(F.pGoal) }}>{pct(F.pGoal)}</div><div className="goal-s">P(minimum) <b style={{ color: probColor(F.pMin) }}>{pct(F.pMin)}</b></div></div>
            <div className="goal-stat"><div className="goal-k">Units MTD</div><div className="goal-v">{act.unitsMtd}</div><div className="goal-s">target {plan.goalUnits ?? "—"} · forecast {F.unitsP50}</div></div>
            <div className="goal-stat"><div className="goal-k">Leads</div><div className="goal-v" style={{ color: L.supportsGoal == null ? undefined : L.supportsGoal ? "var(--good)" : "var(--crit)" }}>{L.mtd}</div><div className="goal-s">need {n1(L.neededRestOfMonth, 0)} more · expect {n1(L.expectedRestOfMonth, 0)}</div></div>
            <div className="goal-stat"><div className="goal-k">Spend MTD</div><div className="goal-v">{usd(S.mtdCents)}</div><div className="goal-s">need {usd(S.requiredRestOfMonthCents)} more at {usd(S.cplBlendedCents)}/lead</div></div>
          </div>

          {/* ── 1. Goal → units → reps */}
          <div className="card" style={{ padding: "16px 18px", marginBottom: 14 }}>
            <div style={{ display: "flex", alignItems: "baseline", gap: 10, flexWrap: "wrap" }}>
              <h3 style={{ margin: 0 }}>1 · Revenue goal → unit plan</h3>
              <span className="viewsub" style={{ margin: 0 }}>{g.goalSource === "revenue_page" ? "Goal/minimum copied from the Revenue page" : g.revenueGoalCents == null ? "No goal yet" : "Goal set by hand"}</span>
              <button className="btn ghost" style={{ marginLeft: "auto", fontSize: 12.5 }} disabled={busy} onClick={async () => { await post({ pull: true }); void load(); }} title="Copy the green (goal) and yellow (minimum) lines from the Revenue page, year-to-date vs last year, for this month and the next three">⤓ Pull from Revenue page</button>
            </div>
            <div className="goal-grid">
              <label className="goal-field"><span>Revenue goal (green)</span><input className="vmsel" placeholder="$" {...field("goal", g.revenueGoalCents == null ? "" : String(Math.round(g.revenueGoalCents / 100)))} /></label>
              <label className="goal-field"><span>Minimum (yellow)</span><input className="vmsel" placeholder="$" {...field("min", g.revenueMinCents == null ? "" : String(Math.round(g.revenueMinCents / 100)))} /></label>
              <label className="goal-field"><span>Camper share of revenue <em>inferred {pct(inf.camperShare)}</em></span><input className="vmsel" placeholder={`${(inf.camperShare * 100).toFixed(0)}`} {...field("share", g.camperShare == null ? "" : String(Math.round(g.camperShare * 100)))} /></label>
              <label className="goal-field"><span>Average camper sale <em>inferred {usd(inf.avgPriceCents)}</em></span><input className="vmsel" placeholder={String(Math.round(inf.avgPriceCents / 100))} {...field("price", g.avgPriceCents == null ? "" : String(Math.round(g.avgPriceCents / 100)))} /></label>
            </div>
            <div className="goal-flow">
              <div><b>{usd(plan.camperRevenueGoal, true)}</b> camper revenue <small>+ {usd(plan.otherRevenueGoal, true)} accessories & other</small></div>
              <div>÷ {usd(plan.price)} = <b>{plan.goalUnits ?? "—"} units</b> <small>minimum {plan.minUnits ?? "—"} · rounded up</small></div>
            </div>
            <div className="goal-grid" style={{ marginTop: 8 }}>
              <label className="goal-field"><span>Decentralized (ambassadors / installers) %</span><input className="vmsel" placeholder="0" {...field("decentral", String(Math.round(g.decentralizedPct * 100)))} /><em>{plan.decentralizedUnits ?? "—"} units</em></label>
              <label className="goal-field"><span>No sales touch % <em>history: {pct(inf.nonRepShare)} of camper sales had no rep deal</em></span><input className="vmsel" placeholder="0" {...field("notouch", String(Math.round(g.noTouchPct * 100)))} /><em>{plan.noTouchUnits ?? "—"} units</em></label>
              <div className="goal-field"><span>Reps must sell</span><div className="goal-big">{plan.repUnitsGoal ?? "—"} <small>units · minimum {plan.repUnitsMin ?? "—"}</small></div></div>
            </div>
            <div style={{ marginTop: 10 }}>
              <div style={{ fontSize: 12.5, color: "var(--text-3)", marginBottom: 6 }}>Assign per rep (writes each rep's unit + revenue goal on the KPI page) · assigned <b style={{ color: plan.repUnitsGoal != null && assignedUnits !== plan.repUnitsGoal ? "var(--warn)" : "var(--good)" }}>{assignedUnits}</b> of {plan.repUnitsGoal ?? "—"}</div>
              <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
                {(inf.reps as any[]).map((r) => (
                  <label key={r.repId} className="goal-rep">
                    <span>{r.name.split(" ")[0]}</span>
                    <input className="vmsel" inputMode="numeric" value={repUnits[r.repId] ?? ""} placeholder="0" onChange={(e) => setRepUnits((s) => ({ ...s, [r.repId]: e.target.value }))} />
                    {r.maxUnitsMonth != null && <em>best month {r.maxUnitsMonth} · avg {n1(r.avgUnitsMonth, 1)} · converts {pct(r.p, 1)}</em>}
                  </label>
                ))}
                <button className="btn ghost" style={{ alignSelf: "end", fontSize: 12.5 }} disabled={plan.repUnitsGoal == null} title="Split the rep units in proportion to each rep's average monthly sales" onClick={() => { const reps = inf.reps as any[]; const w = reps.map((r) => Math.max(0.5, r.avgUnitsMonth || 0)); const tot = w.reduce((a: number, b: number) => a + b, 0); const target = plan.repUnitsGoal ?? 0; const next: Record<string, string> = {}; let acc = 0; reps.forEach((r, i) => { const u = i === reps.length - 1 ? Math.round(target - acc) : Math.round((target * w[i]) / tot); acc += u; next[r.repId] = String(Math.max(0, u)); }); setRepUnits(next); }}>Split by history</button>
              </div>
            </div>
            <div style={{ display: "flex", justifyContent: "flex-end", marginTop: 10 }}><button className={`btn ${dirty ? "primary" : "ghost"}`} disabled={busy || !dirty} onClick={() => void saveGoals()}>Save plan</button></div>
          </div>

          {/* ── 2. Leads */}
          <div className="card" style={{ padding: "16px 18px", marginBottom: 14 }}>
            <h3 style={{ marginTop: 0 }}>2 · Leads</h3>
            {(() => {
              const cohorts = (inf.cohorts ?? []) as { m: string; leads: number; wins: number; rate: number; ageDays: number; maturity: number; projectedRate: number; projectedWins: number; mature: boolean; inWindow: boolean }[];
              const cw = inf.conversionWindow as { from: string; to: string; leads: number; projectedWins: number };
              const mon = (m: string) => new Date(`${m}-01T12:00:00Z`).toLocaleDateString([], { month: "short", timeZone: "UTC" });
              const repTarget = plan.repUnitsGoal, repMtd = Object.values(act.repUnitsMtd as Record<string, number>).reduce((a, b) => a + Number(b), 0);
              const fromNew = repTarget == null ? null : Math.max(0, repTarget - repMtd - L.pipelineUnitsExpected);
              const inMonthShare = L.newLeadUnitsExpected > 0 && L.expectedRestOfMonth > 0 ? L.newLeadUnitsExpected / (L.expectedRestOfMonth * inf.conversion) : null;
              const perDayNeeded = L.neededRestOfMonth != null && L.remainingDays > 0 ? L.neededRestOfMonth / L.remainingDays : null;
              return (
                <>
                  {/* A. Conversion */}
                  <div className="goal-sub">
                    <div className="goal-k">Lead → camper sale</div>
                    <div style={{ display: "flex", gap: 16, alignItems: "baseline", flexWrap: "wrap" }}>
                      <span className="goal-v2">{pct(inf.conversion, 1)}</span>
                      <span style={{ fontSize: 13, color: "var(--text-2)" }}>of leads created <b>{mon(cw.from)}–{mon(cw.to)}</b> buy a camper ({cw.leads.toLocaleString()} leads → ≈{Math.round(cw.projectedWins)} sales). Young months are projected to their finish using the timing curve below; hot-list imports and existing customers aren't counted as leads.</span>
                    </div>
                    <table style={{ width: "100%", borderCollapse: "collapse", marginTop: 8, fontSize: 12.5 }}>
                      <thead><tr>{["Lead month", "Leads", "Sold so far", "Rate so far", "Age", "Expected final"].map((h, i) => <th key={h} style={{ textAlign: i ? "right" : "left", padding: "4px 6px", color: "var(--text-3)", fontWeight: 600, borderBottom: "1px solid var(--border-soft)", fontSize: 11.5 }}>{h}</th>)}</tr></thead>
                      <tbody>
                        {cohorts.slice(-8).map((c) => (
                          <tr key={c.m} style={{ opacity: c.inWindow ? 1 : 0.55 }}>
                            <td style={{ padding: "4px 6px", borderBottom: "1px solid var(--border-soft)" }}>{mon(c.m)} {c.m.slice(0, 4)}{c.inWindow ? "" : <span style={{ color: "var(--text-3)" }}> · not in headline</span>}</td>
                            <td style={{ textAlign: "right", padding: "4px 6px", borderBottom: "1px solid var(--border-soft)" }}>{c.leads.toLocaleString()}</td>
                            <td style={{ textAlign: "right", padding: "4px 6px", borderBottom: "1px solid var(--border-soft)" }}>{c.wins}</td>
                            <td style={{ textAlign: "right", padding: "4px 6px", borderBottom: "1px solid var(--border-soft)" }}>{pct(c.rate, 1)}</td>
                            <td style={{ textAlign: "right", padding: "4px 6px", borderBottom: "1px solid var(--border-soft)", color: "var(--text-3)" }}>{c.ageDays}d {c.mature ? "· mature" : `· ${Math.round(c.maturity * 100)}% in`}</td>
                            <td style={{ textAlign: "right", padding: "4px 6px", borderBottom: "1px solid var(--border-soft)", fontWeight: 700 }}>{c.mature ? pct(c.rate, 1) : `≈${pct(c.projectedRate, 1)}`}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>

                  {/* B. Timing */}
                  <div className="goal-sub">
                    <div className="goal-k">When buyers buy (after the lead arrives)</div>
                    <div style={{ fontSize: 13.5, color: "var(--text-2)", marginTop: 4 }}>
                      Half of the people who buy do so within <b>{inf.medianDaysToBuy ?? "—"} days</b>; {pct((inf.lagDays as any[]).find((x) => x.d === 30)?.f)} within a month, {pct((inf.lagDays as any[]).find((x) => x.d === 90)?.f)} within three. By calendar month: <b>{pct(inf.lagShares[0])}</b> buy in the month the lead came in, <b>{pct(inf.lagShares[1])}</b> the next month, {pct(inf.lagShares[2])} two months later, {pct(inf.lagShares[3])} later than that.
                    </div>
                    <div style={{ display: "flex", gap: 4, marginTop: 8, height: 14, borderRadius: 6, overflow: "hidden", border: "1px solid var(--border-soft)" }}>
                      {(inf.lagShares as number[]).map((v, i) => <div key={i} title={["same month", "next month", "2 months later", "later"][i] + ` ${pct(v)}`} style={{ width: `${v * 100}%`, background: ["#4cc44c", "#4a94ec", "#7a5cc9", "#9c9285"][i] }} />)}
                    </div>
                    <div style={{ display: "flex", gap: 14, fontSize: 11.5, color: "var(--text-3)", marginTop: 4 }}>{["same month", "next month", "2 months later", "later"].map((l, i) => <span key={l}><span style={{ display: "inline-block", width: 9, height: 9, borderRadius: 2, background: ["#4cc44c", "#4a94ec", "#7a5cc9", "#9c9285"][i], marginRight: 4 }} />{l}</span>)}</div>
                    <div style={{ fontSize: 12.5, color: "var(--text-3)", marginTop: 6 }}>So a month's sales lean on two lead months: this one and the one before. Leads you generate now are mostly this month's and next month's sales.</div>
                  </div>

                  {/* C. This month's maths */}
                  <div className="goal-sub">
                    <div className="goal-k">This month, for the reps' {repTarget ?? "—"} units</div>
                    {repTarget == null ? <div className="viewsub">Set a revenue goal above and this becomes the lead plan.</div> : (
                      <div className="goal-math">
                        <div><span className="goal-math-n">{repMtd}</span><span>already sold by reps</span></div>
                        <div className="goal-math-op">+</div>
                        <div><span className="goal-math-n">{n1(L.pipelineUnitsExpected, 1)}</span><span>expected from the {L.openPipeline.toLocaleString()} open leads, given their age and the timing curve</span></div>
                        <div className="goal-math-op">+</div>
                        <div><span className="goal-math-n" style={{ color: L.supportsGoal ? "var(--good)" : "var(--crit)" }}>{fromNew == null ? "—" : n1(fromNew, 1)}</span><span>must come from leads not created yet</span></div>
                        <div className="goal-math-op">→</div>
                        <div><span className="goal-math-n" style={{ color: L.supportsGoal ? "var(--good)" : "var(--crit)" }}>{L.neededRestOfMonth == null ? "—" : L.neededRestOfMonth.toLocaleString()}</span><span>new leads needed in the next {L.remainingDays} days{perDayNeeded != null ? ` (${n1(perDayNeeded, 1)}/day)` : ""}: {pct(inf.conversion, 1)} convert, and only {pct(inmonthShareSafe(inMonthShare))} of those sales land before month end</span></div>
                      </div>
                    )}
                    <div style={{ fontSize: 13, marginTop: 8, color: "var(--text-2)" }}>
                      Run-rate is <b>{n1(L.perDay, 1)} leads/day</b> (last 30 days) → about <b>{Math.round(L.expectedRestOfMonth).toLocaleString()}</b> more this month.{" "}
                      {L.supportsGoal == null ? "" : L.supportsGoal ? <span style={{ color: "var(--good)", fontWeight: 700 }}>✓ That covers it.</span> : <span style={{ color: "var(--crit)", fontWeight: 700 }}>Short by {Math.round((L.neededRestOfMonth ?? 0) - L.expectedRestOfMonth).toLocaleString()} leads.</span>}
                      {L.neededForNextMonth != null && <> Next month's rep target also wants <b>{L.neededForNextMonth.toLocaleString()}</b> of this month's leads ({pct(inf.lagShares[1])} of a month's sales come from the prior month's leads).</>}
                    </div>
                  </div>

                  {/* D. Sources */}
                  <div className="goal-sub" style={{ borderBottom: 0, paddingBottom: 0 }}>
                    <div className="goal-k">Conversion by source · leads from {mon(cw.from)}–{mon(cw.to)}</div>
                    <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 6 }}>
                      {(inf.sourceMix as any[]).slice(0, 10).map((s) => (
                        <span key={s.source} className="tx-chip" style={{ padding: "3px 9px", fontSize: 12.5 }} title={`${s.won} sold of ${s.leads} leads so far · average lead age ${s.avgAgeDays} days`}>
                          {s.source} {s.p == null ? <b style={{ color: "var(--text-3)" }}>too new to rate ({s.won}/{s.leads}, ~{s.avgAgeDays}d old)</b> : <b>{pct(s.p, 1)}</b>} <span style={{ color: "var(--text-3)" }}>· {s.leads} leads</span>
                        </span>
                      ))}
                    </div>
                  </div>
                </>
              );
            })()}
          </div>

          {/* ── 3. Spend */}
          <div className="card" style={{ padding: "16px 18px", marginBottom: 14 }}>
            <h3 style={{ marginTop: 0 }}>3 · Spend</h3>
            <div className="goal-kpis">
              <div><div className="goal-k">Blended cost per lead (30d)</div><div className="goal-v2">{usd(S.cplBlendedCents)}</div><div className="goal-s">{usd(S.spend30Cents)} ÷ {S.newDeals30} new leads</div></div>
              <div><div className="goal-k">Spend MTD</div><div className="goal-v2">{usd(S.mtdCents)}</div><div className="goal-s">on pace for {usd(S.onCurrentPaceCents)} more this month</div></div>
              <div><div className="goal-k">Needed (rest of month)</div><div className="goal-v2">{usd(S.requiredRestOfMonthCents)}</div><div className="goal-s">{n1(L.neededRestOfMonth, 0)} leads × {usd(S.cplBlendedCents)}</div></div>
              <div><div className="goal-k">For next month's goal</div><div className="goal-v2">{usd(S.requiredForNextMonthCents)}</div><div className="goal-s">{n1(L.neededForNextMonth, 0)} leads × {usd(S.cplBlendedCents)}</div></div>
            </div>
            {S.channels?.length > 0 && <div style={{ fontSize: 12.5, color: "var(--text-3)", marginTop: 8 }}>By channel: {(S.channels as any[]).filter((c) => c.spendCents > 0).map((c) => `${c.channel} ${usd(c.cplCents)}/lead (${usd(c.spendCents)} → ${c.leads} attributed)`).join(" · ")} — attribution covers only part of leads, so the blended number is the planning figure.</div>}
          </div>

          {/* ── 4. Forecaster */}
          <div className="card" style={{ padding: "16px 18px", marginBottom: 14 }}>
            <h3 style={{ marginTop: 0 }}>4 · Forecaster</h3>
            <div className="viewsub" style={{ marginTop: -4 }}>4,000 simulations of the rest of the month: each rep converts their share of new leads plus their open pipeline (own conversion rate, capped by their best-month capacity), plus sales with no rep, price variance, and accessories revenue. A new hire ramps at 70% conversion / 60% capacity.</div>
            <table style={{ width: "100%", borderCollapse: "collapse", marginTop: 8, fontSize: 13 }}>
              <thead><tr>{["Scenario", "Reps", "P(goal)", "P(min)", "Revenue P50", "Units P50", "Leads: expect / need", "Capacity"].map((h, i) => <th key={h} style={{ textAlign: i ? "right" : "left", padding: "6px 8px", color: "var(--text-3)", fontWeight: 600, borderBottom: "1px solid var(--border-soft)", fontSize: 11.5 }}>{h}</th>)}</tr></thead>
              <tbody>
                {[...(data.scenarios ?? [F]), ...(customResult ? [customResult] : [])].map((s, i) => (
                  <tr key={i} style={{ fontWeight: i === 0 ? 700 : 500 }}>
                    <td style={{ padding: "6px 8px", borderBottom: "1px solid var(--border-soft)" }}>{s.label}</td>
                    <td style={{ textAlign: "right", padding: "6px 8px", borderBottom: "1px solid var(--border-soft)" }}>{s.repCount}</td>
                    <td style={{ textAlign: "right", padding: "6px 8px", borderBottom: "1px solid var(--border-soft)", color: probColor(s.pGoal), fontWeight: 800 }}>{pct(s.pGoal)}</td>
                    <td style={{ textAlign: "right", padding: "6px 8px", borderBottom: "1px solid var(--border-soft)", color: probColor(s.pMin) }}>{pct(s.pMin)}</td>
                    <td style={{ textAlign: "right", padding: "6px 8px", borderBottom: "1px solid var(--border-soft)" }}>{usd(s.revenueP50, true)} <span style={{ color: "var(--text-3)", fontSize: 11 }}>({usd(s.revenueP10, true)}–{usd(s.revenueP90, true)})</span></td>
                    <td style={{ textAlign: "right", padding: "6px 8px", borderBottom: "1px solid var(--border-soft)" }}>{s.unitsP50}</td>
                    <td style={{ textAlign: "right", padding: "6px 8px", borderBottom: "1px solid var(--border-soft)" }}>{n1(s.leadsExpected, 0)} / {n1(s.leadsNeeded, 0)} {s.leadsNeeded != null && (s.leadsExpected >= s.leadsNeeded ? <span style={{ color: "var(--good)" }}>✓</span> : <span style={{ color: "var(--crit)" }}>short</span>)}</td>
                    <td style={{ textAlign: "right", padding: "6px 8px", borderBottom: "1px solid var(--border-soft)" }}>{n1(s.capacityUnits, 0)} units {s.capacityBound ? <span style={{ color: "var(--warn)" }} title="Reps can't work all the leads they'd get — more leads won't help without more reps">⚠ capped</span> : <span style={{ color: "var(--text-3)" }}>room</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div style={{ display: "flex", gap: 12, alignItems: "flex-end", flexWrap: "wrap", marginTop: 12, fontSize: 13 }}>
              <label className="goal-field" style={{ minWidth: 120 }}><span>Add reps</span><input className="vmsel" type="number" min={0} max={5} value={custom.addReps} onChange={(e) => setCustom((c) => ({ ...c, addReps: Number(e.target.value) }))} /></label>
              <div className="goal-field"><span>Remove</span><div style={{ display: "flex", gap: 6 }}>{(inf.reps as any[]).map((r) => <button key={r.repId} className={`btn ghost${custom.removeRepIds.includes(r.repId) ? " active" : ""}`} style={{ fontSize: 12, padding: "4px 8px" }} onClick={() => setCustom((c) => ({ ...c, removeRepIds: c.removeRepIds.includes(r.repId) ? c.removeRepIds.filter((x) => x !== r.repId) : [...c.removeRepIds, r.repId] }))}>{r.name.split(" ")[0]}</button>)}</div></div>
              <label className="goal-field" style={{ minWidth: 140 }}><span>Lead flow {custom.leadsPct}%</span><input type="range" min={25} max={300} step={5} value={custom.leadsPct} onChange={(e) => setCustom((c) => ({ ...c, leadsPct: Number(e.target.value) }))} /></label>
              <button className="btn primary" disabled={busy} onClick={() => void runCustom()}>Run scenario</button>
            </div>
            <div style={{ marginTop: 12, fontSize: 12.5, color: "var(--text-2)" }}>
              <b>Current team, rest of month:</b> {F.perRep.map((r) => `${r.name.split(" ")[0]} ${n1(r.expectedUnits, 1)} units (cap ${n1(r.capacityRemaining, 0)}, converts ${pct(r.p, 1)})`).join(" · ")} · no-rep sales {n1(F.expectedNonRepUnits, 1)}
            </div>
          </div>
          <div className="viewsub">Reps' monthly unit and revenue targets from this plan appear on <Link href="/kpi" style={{ color: "var(--accent)" }}>Rep KPIs</Link>, and the company line at the top of that page tracks this month against everything here.</div>
        </>
      )}
    </div>
  );
}
