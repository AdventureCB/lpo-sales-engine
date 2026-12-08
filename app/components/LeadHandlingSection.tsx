"use client";

import { useEffect, useState } from "react";

/**
 * Lead handling by source: leads created in a range → attempted / contacted /
 * untouched per source, and speed to first attempt. Used on Funnel health
 * (admin: team or any rep) and on the Scoreboard (each rep sees their own).
 * `apiPath` decides the scope the server will allow.
 */

const localDate = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

interface HandlingRow { source: string; leads: number; attempted: number; contacted: number; unattempted: number; avgHoursFirstAttempt: number | null; medianHoursFirstAttempt: number | null }
interface HandlingReport {
  start: string; end: string; rep: number | null;
  totals: { leads: number; attempted: number; contacted: number; unattempted: number; avgHoursFirstAttempt: number | null; medianHoursFirstAttempt: number | null };
  sources: HandlingRow[];
  unattemptedDeals: { id: string; title: string; source: string; createdAt: string; owner: string | null; status: string }[];
}

const hrs = (h: number | null | undefined) => (h == null ? "—" : h < 1 ? `${Math.round(h * 60)}m` : h < 48 ? `${h.toFixed(1)}h` : `${(h / 24).toFixed(1)}d`);
const pctOf = (n: number, d: number) => (d > 0 ? `${Math.round((100 * n) / d)}%` : "—");

/** Lead handling by source: leads created in the range → attempted / contacted / untouched, and speed to first attempt. */
export function LeadHandlingSection({ title, intro, status, roster, excludeHotlist, apiPath, compact }: {
  title: string; intro: string; status: "all" | "open" | "closed";
  roster?: { id: number; name: string; email: string | null }[]; // omitted = no rep picker (the server scopes to the caller)
  excludeHotlist: boolean;
  apiPath: string;
  compact?: boolean;
}) {
  // Deep link from the Rep KPIs tile: ?hrep=<pipedrive id>&hstart=YYYY-MM-DD&hend=YYYY-MM-DD#lead-handling
  const qp = (k: string) => { try { return new URLSearchParams(window.location.search).get(k) ?? ""; } catch { return ""; } };
  const [start, setStart] = useState(() => qp("hstart") || localDate(new Date(Date.now() - 29 * 86_400_000)));
  const [end, setEnd] = useState(() => qp("hend") || localDate(new Date()));
  const [rep, setRep] = useState(() => qp("hrep"));
  useEffect(() => { if (typeof window !== "undefined" && window.location.hash === "#lead-handling") setTimeout(() => document.getElementById("lead-handling")?.scrollIntoView({ behavior: "smooth", block: "start" }), 400); }, []);
  const [data, setData] = useState<HandlingReport | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [showUnattempted, setShowUnattempted] = useState(false);
  useEffect(() => {
    if (!start || !end || start > end) return;
    setErr(null);
    fetch(`${apiPath}?start=${start}&end=${end}${rep ? `&rep=${rep}` : ""}&exclHotlist=${excludeHotlist ? 1 : 0}&status=${status}`)
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
      .then(setData)
      .catch((e) => setErr(String(e)));
  }, [start, end, rep, excludeHotlist, status, apiPath]);
  const onPreset = (which: "7d" | "30d" | "month" | "last") => {
    const now = new Date();
    if (which === "month") { setStart(localDate(new Date(now.getFullYear(), now.getMonth(), 1))); setEnd(localDate(now)); return; }
    if (which === "last") { setStart(localDate(new Date(now.getFullYear(), now.getMonth() - 1, 1))); setEnd(localDate(new Date(now.getFullYear(), now.getMonth(), 0))); return; }
    setStart(localDate(new Date(now.getTime() - (which === "7d" ? 6 : 29) * 86_400_000)));
    setEnd(localDate(now));
  };
  const onStart = setStart, onEnd = setEnd, onRep = setRep, onToggleUnattempted = () => setShowUnattempted((v) => !v);
  const th: React.CSSProperties = { textAlign: "right", fontSize: 12, color: "var(--text-3)", fontWeight: 600, padding: "6px 8px", borderBottom: "1px solid var(--border-soft)", whiteSpace: "nowrap" };
  const td: React.CSSProperties = { textAlign: "right", padding: "6px 8px", borderBottom: "1px solid var(--border-soft)", fontSize: 13, fontVariantNumeric: "tabular-nums", whiteSpace: "nowrap" };
  const cell = (n: number, d: number, warn?: boolean) => <td style={{ ...td, color: warn && d > 0 && n / d >= 0.25 ? "var(--crit)" : undefined }}>{n} <span style={{ color: "var(--text-3)" }}>{pctOf(n, d)}</span></td>;
  const t = data?.totals;
  return (
    <div className="card" id="lead-handling" style={{ marginBottom: 16, scrollMarginTop: 16 }}>
      <h3 style={{ margin: "0 0 4px" }}>{title}</h3>
      <div className="viewsub" style={{ marginBottom: 8 }}>
        {intro} Attempt = outbound call, or a manual text/email from a rep (campaign auto-sends don&apos;t count). Contacted = a connected call, or the customer wrote back by text/email.
      </div>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center", marginBottom: 10 }}>
        {roster && (
          <select className="vmsel" style={{ width: "auto" }} value={rep} onChange={(e) => onRep(e.target.value)}>
            <option value="">Whole team</option>
            {roster.map((r) => <option key={r.id} value={String(r.id)}>{r.name}</option>)}
          </select>
        )}
        <input className="vmsel" type="date" style={{ width: "auto" }} value={start} onChange={(e) => onStart(e.target.value)} />
        <span style={{ color: "var(--text-3)" }}>→</span>
        <input className="vmsel" type="date" style={{ width: "auto" }} value={end} onChange={(e) => onEnd(e.target.value)} />
        {([["7d", "7d"], ["30d", "30d"], ["month", "This month"], ["last", "Last month"]] as const).map(([k, l]) => (
          <button key={k} className="btn ghost" style={{ padding: "3px 10px", fontSize: 12.5 }} onClick={() => onPreset(k)}>{l}</button>
        ))}
      </div>
      {err && <p className="viewsub" style={{ color: "var(--crit)" }}>{err}</p>}
      {!data && !err && <p className="viewsub">Loading…</p>}
      {data && t && (
        <>
          <div style={{ display: "flex", gap: 10, flexWrap: "wrap", marginBottom: 10 }}>
            {[["Leads", String(t.leads), ""], ["Attempted", `${t.attempted}`, pctOf(t.attempted, t.leads)], ["Contacted", `${t.contacted}`, pctOf(t.contacted, t.leads)], ["Unattempted", `${t.unattempted}`, pctOf(t.unattempted, t.leads)], ["Avg time to 1st attempt", hrs(t.avgHoursFirstAttempt), `median ${hrs(t.medianHoursFirstAttempt)}`]].map(([l, v, s]) => (
              <div key={l} style={{ flex: "1 1 130px", border: "1px solid var(--border-soft)", borderRadius: 8, padding: "8px 12px" }}>
                <div style={{ fontSize: 12, color: "var(--text-3)" }}>{l}</div>
                <div style={{ fontSize: 22, fontWeight: 750, fontVariantNumeric: "tabular-nums" }}>{v}</div>
                {s && <div style={{ fontSize: 12, color: l === "Unattempted" && t.leads > 0 && t.unattempted / t.leads >= 0.25 ? "var(--crit)" : "var(--text-3)" }}>{s}</div>}
              </div>
            ))}
          </div>
          <div style={{ overflowX: "auto" }}>
            <table style={{ width: "100%", borderCollapse: "collapse" }}>
              <thead>
                <tr><th style={{ ...th, textAlign: "left" }}>Source</th><th style={th}>Leads</th><th style={th}>Attempted</th><th style={th}>Contacted</th><th style={th}>Unattempted</th><th style={th}>Avg to 1st attempt</th><th style={th}>Median</th></tr>
              </thead>
              <tbody>
                {data.sources.map((r) => (
                  <tr key={r.source}>
                    <td style={{ ...td, textAlign: "left" }}>{r.source}</td>
                    <td style={td}>{r.leads}</td>
                    {cell(r.attempted, r.leads)}
                    {cell(r.contacted, r.leads)}
                    {cell(r.unattempted, r.leads, true)}
                    <td style={td}>{hrs(r.avgHoursFirstAttempt)}</td>
                    <td style={td}>{hrs(r.medianHoursFirstAttempt)}</td>
                  </tr>
                ))}
                {data.sources.length === 0 && <tr><td colSpan={7} style={{ ...td, textAlign: "left", color: "var(--text-3)" }}>No leads created in this range.</td></tr>}
              </tbody>
            </table>
          </div>
          {data.unattemptedDeals.length > 0 && (
            <div style={{ marginTop: 10 }}>
              <button className="btn ghost" style={{ padding: "3px 10px", fontSize: 12.5 }} onClick={onToggleUnattempted}>
                {showUnattempted ? "Hide" : "Show"} the {data.unattemptedDeals.length} {status === "closed" ? "won/lost leads that were never attempted" : "still-open leads nobody has tried yet"}
              </button>
              {showUnattempted && (
                <div style={{ marginTop: 6, display: "grid", gap: 2, maxHeight: 360, overflowY: "auto" }}>
                  {data.unattemptedDeals.map((d) => (
                    <div key={d.id} style={{ fontSize: 13, display: "flex", gap: 10 }}>
                      <a href={`/crm/deal/${d.id}`} style={{ color: "var(--accent)" }}>{d.title}</a>
                      <span style={{ color: "var(--text-3)" }}>{d.source} · {d.owner ?? "unassigned"} · {new Date(d.createdAt).toLocaleDateString("en-US", { month: "short", day: "numeric" })}{status === "closed" ? ` · ${d.status}` : ""}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}
