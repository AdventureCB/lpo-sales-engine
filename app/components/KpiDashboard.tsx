"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";

/**
 * Rep KPI scorecards (Kyle 12/8) — four KPIs per rep for the month, reviewed
 * Monday mornings, snapshotted monthly. Admin-only until approved.
 */
type Status = "ok" | "warn" | "bad" | "na";
interface Rep {
  repId: string; name: string; email: string | null; pipedriveUserId?: number | null;
  sales: { units: number; revenueCents: number; unitGoal: number | null; revenueGoalCents: number | null; goalMonth: string | null; status: Status; pctOfGoal: number | null };
  engagement: { avgPct: number | null; days: number; weightedPct: number | null; status: Status; daily: { day: string; pct: number | null; observedS: number }[] };
  leads: { leads: number; attempted: number; contacted: number; attemptRate: number | null; contactRate: number | null; share: number | null; fairShare: number; attemptIndex: number | null; contactIndex: number | null; teamLeads: number; status: Status };
  reviews: { avg: number | null; count: number; status: Status };
  overall: Status;
}
interface Data {
  month: string; asOf: string; isCurrent: boolean; reps: Rep[]; team: { leads: number; attempted: number; contacted: number; units: number; revenueCents: number };
  config: { engagement_good: number; engagement_bad: number; attempt_target: number; contact_target: number; review_min: number; rep_visible: boolean };
  history: { month: string; reps: Rep[] }[]; repNames: Record<string, string>;
}

const COLOR: Record<Status, string> = { ok: "var(--good)", warn: "var(--warn)", bad: "var(--crit)", na: "var(--text-3)" };
const LABEL: Record<Status, string> = { ok: "On track", warn: "Watch", bad: "Off track", na: "No data" };
const usd = (c: number) => `$${Math.round(c / 100).toLocaleString()}`;
const pct = (v: number | null, d = 0) => (v == null ? "—" : `${v.toFixed(d)}%`);
const monthLabel = (m: string) => new Date(`${m}-01T12:00:00Z`).toLocaleDateString([], { month: "long", year: "numeric", timeZone: "UTC" });
const shiftMonth = (m: string, n: number) => { const [y, mo] = m.split("-").map(Number); return new Date(Date.UTC(y, mo - 1 + n, 1)).toISOString().slice(0, 7); };

export function KpiDashboard({ isAdmin = true }: { isAdmin?: boolean }) {
  const [month, setMonth] = useState(() => new Date().toLocaleDateString("en-CA", { timeZone: "America/Los_Angeles" }).slice(0, 7));
  const [data, setData] = useState<Data | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [editGoals, setEditGoals] = useState<Record<string, { units: string; revenue: string }>>({});

  const load = useCallback(() => {
    setErr(null);
    fetch(`/api/admin/kpi?month=${month}`).then(async (r) => { const d = await r.json(); if (!r.ok) throw new Error(d.error ?? `HTTP ${r.status}`); return d; }).then((d: Data) => { setData(d); setEditGoals({}); }).catch((e) => setErr(e.message));
  }, [month]);
  useEffect(() => { setData(null); void load(); }, [load]);

  const saveGoal = async (rep: Rep) => {
    const e = editGoals[rep.repId]; if (!e) return;
    setBusy(true);
    await fetch("/api/admin/kpi", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ goals: [{ repId: rep.repId, month, unitGoal: e.units === "" ? null : Number(e.units), revenueGoalCents: e.revenue === "" ? null : Math.round(Number(e.revenue.replace(/[^0-9.]/g, "")) * 100) }] }) }).catch(() => {});
    setBusy(false); void load();
  };
  const saveConfig = async (patch: Record<string, unknown>) => { setBusy(true); await fetch("/api/admin/kpi", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ config: patch }) }).catch(() => {}); setBusy(false); void load(); };

  const cfg = data?.config;
  return (
    <div>
      <div className="viewhead" style={{ alignItems: "center", gap: 12, flexWrap: "wrap" }}>
        <h1>🎯 {isAdmin ? "Rep KPIs" : "My KPIs"}</h1>
        <div style={{ display: "flex", gap: 6, alignItems: "center", marginLeft: "auto" }}>
          <button className="btn ghost" onClick={() => setMonth(shiftMonth(month, -1))}>‹</button>
          <b style={{ minWidth: 150, textAlign: "center" }}>{monthLabel(month)}</b>
          <button className="btn ghost" onClick={() => setMonth(shiftMonth(month, 1))} disabled={!!data && data.isCurrent}>›</button>
        </div>
      </div>
      <p className="viewsub">
        Four KPIs, reviewed Monday mornings, recorded monthly. <b>Sales</b>: hit the unit goal <i>or</i> the revenue goal. <b>Engagement</b>: MTD average productive share ≥ {cfg?.engagement_good ?? 80}% (below {cfg?.engagement_bad ?? 65}% is very bad).
        <b> Lead handling</b>: {cfg?.attempt_target ?? 80}% of their leads attempted / {cfg?.contact_target ?? 20}% contacted, with their share of the month's leads shown alongside.
        <b> Call reviews</b>: average scorecard ≥ {cfg?.review_min ?? 3} / 5.{data ? ` Through ${data.asOf}.` : ""}
      </p>
      {cfg && isAdmin && (
        <div style={{ display: "flex", gap: 14, alignItems: "center", flexWrap: "wrap", fontSize: 13, color: "var(--text-2)", margin: "-4px 0 16px" }}>
          <label style={{ display: "flex", gap: 6, alignItems: "center" }}>
            <input type="checkbox" checked={cfg.rep_visible} disabled={busy} onChange={(e) => void saveConfig({ rep_visible: e.target.checked })} />
            Reps can see their own scorecard + My Focus {cfg.rep_visible ? "(ON — admins no longer get the sidebar Focus bar)" : "(off — admin only)"}
          </label>
          <span style={{ color: "var(--text-3)" }}>Thresholds: engagement {cfg.engagement_good}/{cfg.engagement_bad} · attempts {cfg.attempt_target}% · contacts {cfg.contact_target}% · reviews ≥{cfg.review_min}</span>
        </div>
      )}
      {err && <p className="viewsub" style={{ color: "var(--crit)" }}>{err}</p>}
      {!data && !err && <p className="viewsub">Computing…</p>}

      {data && (
        <>
          {isAdmin && <div className="viewsub" style={{ marginBottom: 10 }}>Team: {data.team.units} units · {usd(data.team.revenueCents)} · {data.team.leads} leads ({data.team.leads ? Math.round((100 * data.team.attempted) / data.team.leads) : 0}% attempted, {data.team.leads ? Math.round((100 * data.team.contacted) / data.team.leads) : 0}% contacted)</div>}
          {data.reps.map((r) => {
            const g = editGoals[r.repId] ?? { units: r.sales.unitGoal?.toString() ?? "", revenue: r.sales.revenueGoalCents != null ? String(Math.round(r.sales.revenueGoalCents / 100)) : "" };
            const dirty = !!editGoals[r.repId];
            return (
              <div key={r.repId} className="card kpi-card" style={{ borderLeft: `4px solid ${COLOR[r.overall]}` }}>
                <div style={{ display: "flex", alignItems: "baseline", gap: 12, marginBottom: 10, flexWrap: "wrap" }}>
                  <b style={{ fontSize: 17 }}>{r.name}</b>
                  <span style={{ color: COLOR[r.overall], fontWeight: 700, fontSize: 13 }}>{LABEL[r.overall]}</span>
                  <span style={{ marginLeft: "auto", fontSize: 12, color: "var(--text-3)" }}>{[r.sales, r.engagement, r.leads, r.reviews].filter((k) => k.status === "ok").length} of 4 on track</span>
                </div>
                <div className="kpi-grid">
                  {/* 1. Sales */}
                  <div className="kpi-tile" style={{ ["--kpi" as any]: COLOR[r.sales.status] }}>
                    <div className="kpi-title">Sales volume <span>{LABEL[r.sales.status]}</span></div>
                    <div className="kpi-big">{r.sales.units} <small>units</small> · {usd(r.sales.revenueCents)}</div>
                    <div className="kpi-sub">
                      {r.sales.unitGoal == null && r.sales.revenueGoalCents == null ? "No goal set" : <>Goal {r.sales.unitGoal ?? "—"} units or {r.sales.revenueGoalCents != null ? usd(r.sales.revenueGoalCents) : "—"}{r.sales.pctOfGoal != null ? ` · ${Math.round(r.sales.pctOfGoal * 100)}% there` : ""}{r.sales.goalMonth && !r.sales.goalMonth.startsWith(month) ? ` (carried from ${r.sales.goalMonth.slice(0, 7)})` : ""}</>}
                    </div>
                    <Link className="kpi-link" href={`/kpi/sales?rep=${r.repId}&month=${month}`}>Deposits & confirmed this month →</Link>
                    {isAdmin && <div className="kpi-goal">
                      <input className="vmsel" placeholder="units" inputMode="numeric" value={g.units} onChange={(e) => setEditGoals((s) => ({ ...s, [r.repId]: { ...g, units: e.target.value } }))} />
                      <input className="vmsel" placeholder="$ revenue" inputMode="numeric" value={g.revenue} onChange={(e) => setEditGoals((s) => ({ ...s, [r.repId]: { ...g, revenue: e.target.value } }))} />
                      <button className={`btn ${dirty ? "primary" : "ghost"}`} disabled={busy || !dirty} onClick={() => void saveGoal(r)}>Set {monthLabel(month).split(" ")[0]} goal</button>
                    </div>}
                  </div>
                  {/* 2. Engagement */}
                  <div className="kpi-tile" style={{ ["--kpi" as any]: COLOR[r.engagement.status] }}>
                    <div className="kpi-title">Engagement <span>{LABEL[r.engagement.status]}</span></div>
                    <div className="kpi-big">{pct(r.engagement.avgPct)} <small>MTD avg</small></div>
                    <div className="kpi-sub">{r.engagement.days} working days · time-weighted {pct(r.engagement.weightedPct)} · goal ≥{cfg!.engagement_good}%</div>
                    <Link className="kpi-link" href={`/focus?rep=${encodeURIComponent(r.email ?? "")}&date=${data.isCurrent ? "" : `${month}-${String(new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).getUTCDate()).padStart(2, "0")}`}`}>My Focus →</Link>
                    <div className="kpi-spark">
                      {r.engagement.daily.map((d) => <div key={d.day} title={`${d.day}: ${d.pct == null ? "—" : Math.round(d.pct * 100) + "%"}`} style={{ height: Math.max(2, (d.pct ?? 0) * 26), background: d.pct == null ? "var(--border-soft)" : d.pct * 100 >= cfg!.engagement_good ? "var(--good)" : d.pct * 100 >= cfg!.engagement_bad ? "var(--warn)" : "var(--crit)" }} />)}
                    </div>
                  </div>
                  {/* 3. Leads */}
                  <div className="kpi-tile" style={{ ["--kpi" as any]: COLOR[r.leads.status] }}>
                    <div className="kpi-title">Lead handling <span>{LABEL[r.leads.status]}</span></div>
                    <div className="kpi-big">{pct(r.leads.attemptRate)} <small>attempted</small> · {pct(r.leads.contactRate)} <small>contacted</small></div>
                    <div className="kpi-sub">goals {cfg!.attempt_target}% attempted / {cfg!.contact_target}% contacted · {r.leads.leads} of the team's {r.leads.teamLeads} leads</div>
                    <Link className="kpi-link" href={`/scoreboard?hrep=${r.pipedriveUserId ?? ""}&hstart=${month}-01&hend=${data.isCurrent ? data.asOf : `${month}-${String(new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).getUTCDate()).padStart(2, "0")}`}#lead-handling`}>Lead handling by source →</Link>
                    <div className="kpi-share" title="Share of the month's leads routed to this rep">
                      <span className="kpi-share-n">{r.leads.share == null ? "—" : `${Math.round(r.leads.share * 100)}%`}</span>
                      <span className="kpi-share-l">of this month's leads</span>
                    </div>
                  </div>
                  {/* 4. Reviews */}
                  <div className="kpi-tile" style={{ ["--kpi" as any]: COLOR[r.reviews.status] }}>
                    <div className="kpi-title">Call reviews <span>{LABEL[r.reviews.status]}</span></div>
                    <div className="kpi-big">{r.reviews.avg == null ? "—" : r.reviews.avg.toFixed(2)} <small>/ 5</small></div>
                    <div className="kpi-sub">{r.reviews.count} reviewed calls · goal ≥ {cfg!.review_min}</div>
                    <Link className="kpi-link" href={data.isCurrent ? `/reviews?rep=${encodeURIComponent(r.name)}&period=month` : `/reviews?rep=${encodeURIComponent(r.name)}&period=custom&start=${month}-01&end=${month}-${String(new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).getUTCDate()).padStart(2, "0")}`}>Call reviews →</Link>
                  </div>
                </div>
              </div>
            );
          })}

          {data.history.length > 0 && (
            <div className="card" style={{ marginTop: 16, padding: "14px 16px" }}>
              <h3 style={{ marginTop: 0 }}>Monthly record</h3>
              <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
                <thead>
                  <tr>{["Rep", ...data.history.map((h) => monthLabel(h.month).split(" ")[0].slice(0, 3)).reverse(), monthLabel(month).split(" ")[0].slice(0, 3) + (data.isCurrent ? " (MTD)" : "")].map((h, i) => <th key={i} style={{ textAlign: i ? "center" : "left", padding: "4px 6px", color: "var(--text-3)", fontWeight: 600, borderBottom: "1px solid var(--border-soft)" }}>{h}</th>)}</tr>
                </thead>
                <tbody>
                  {data.reps.map((r) => (
                    <tr key={r.repId}>
                      <td style={{ padding: "6px", borderBottom: "1px solid var(--border-soft)" }}><b>{r.name}</b></td>
                      {[...data.history].reverse().map((h) => { const x = h.reps.find((y) => y.repId === r.repId); return <td key={h.month} style={{ textAlign: "center", padding: "6px", borderBottom: "1px solid var(--border-soft)" }}>{x ? <Dots r={x} /> : <span style={{ color: "var(--text-3)" }}>—</span>}</td>; })}
                      <td style={{ textAlign: "center", padding: "6px", borderBottom: "1px solid var(--border-soft)" }}><Dots r={r} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <div style={{ fontSize: 11.5, color: "var(--text-3)", marginTop: 8 }}>Dots: sales · engagement · leads · reviews. Green on track, amber watch, red off track, grey no data. Past months are frozen snapshots.</div>
            </div>
          )}
        </>
      )}
    </div>
  );
}

function Dots({ r }: { r: Rep }) {
  const items: [string, Status, string][] = [
    ["Sales", r.sales.status, `${r.sales.units} units · ${usd(r.sales.revenueCents)}`],
    ["Engagement", r.engagement.status, pct(r.engagement.avgPct)],
    ["Leads", r.leads.status, `${pct(r.leads.attemptRate)} / ${pct(r.leads.contactRate)}`],
    ["Reviews", r.reviews.status, r.reviews.avg == null ? "—" : r.reviews.avg.toFixed(2)],
  ];
  return <span style={{ display: "inline-flex", gap: 4 }}>{items.map(([k, s, v]) => <span key={k} title={`${k}: ${v}`} style={{ width: 10, height: 10, borderRadius: "50%", background: COLOR[s], display: "inline-block" }} />)}</span>;
}
