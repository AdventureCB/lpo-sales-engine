"use client";

import { useEffect, useState } from "react";

/**
 * Funnel health → "How hard do we work each source's leads?" (Kyle 12/14).
 * Cohort = lead source; each bar splits that source's leads by how many
 * outbound calls they received (0 / 1 / 2 / 3–4 / 5+), with leads, average
 * calls per lead and the share we actually connected with alongside.
 */
interface Row { source: string; leads: number; calls: number; avgCalls: number; medianCalls: number; n0: number; n1: number; n2: number; n34: number; n5p: number; connected: number }
interface Report { start: string; end: string; sources: Row[]; totals: Row & { avgCalls: number } }

const localDate = (d: Date) => new Intl.DateTimeFormat("en-CA").format(d);
// One hue, light → dark = more calls (sequential; the buckets are ordered magnitude).
const BUCKETS: { key: keyof Row; label: string; color: string }[] = [
  { key: "n0", label: "0 calls", color: "rgba(150,140,125,0.28)" },
  { key: "n1", label: "1 call", color: "#9ec5f0" },
  { key: "n2", label: "2 calls", color: "#5a9be0" },
  { key: "n34", label: "3–4 calls", color: "#2f6fc0" },
  { key: "n5p", label: "5+ calls", color: "#1b4a8a" },
];

export function CallAttemptsSection({ roster, excludeHotlist }: { roster?: { id: number; name: string; email: string | null }[]; excludeHotlist: boolean }) {
  const [start, setStart] = useState(() => localDate(new Date(Date.now() - 29 * 86_400_000)));
  const [end, setEnd] = useState(() => localDate(new Date()));
  const [rep, setRep] = useState("");
  const [data, setData] = useState<Report | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [minLeads, setMinLeads] = useState(5);
  // Kyle 12/18: judge effort only on leads that COULD be called, and leave out
  // the ones who wrote back (their conversation moved to text/email).
  const [requirePhone, setRequirePhone] = useState(false);
  const [exclReplied, setExclReplied] = useState(false);
  useEffect(() => {
    if (!start || !end || start > end) return;
    setErr(null);
    fetch(`/api/admin/ad-roi/call-attempts?start=${start}&end=${end}${rep ? `&rep=${rep}` : ""}&exclHotlist=${excludeHotlist ? 1 : 0}&requirePhone=${requirePhone ? 1 : 0}&exclReplied=${exclReplied ? 1 : 0}`)
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
      .then(setData)
      .catch((e) => setErr(String(e)));
  }, [start, end, rep, excludeHotlist, requirePhone, exclReplied]);
  const onPreset = (which: "7d" | "30d" | "month" | "last") => {
    const now = new Date();
    if (which === "month") { setStart(localDate(new Date(now.getFullYear(), now.getMonth(), 1))); setEnd(localDate(now)); return; }
    if (which === "last") { setStart(localDate(new Date(now.getFullYear(), now.getMonth() - 1, 1))); setEnd(localDate(new Date(now.getFullYear(), now.getMonth(), 0))); return; }
    setStart(localDate(new Date(now.getTime() - (which === "7d" ? 6 : 29) * 86_400_000))); setEnd(localDate(now));
  };
  const rows = (data?.sources ?? []).filter((r) => r.leads >= minLeads);
  const t = data?.totals;
  const pct = (n: number, d: number) => (d ? Math.round((100 * n) / d) : 0);
  return (
    <div className="card" style={{ marginBottom: 16 }}>
      <div style={{ display: "flex", alignItems: "baseline", gap: 12, flexWrap: "wrap" }}>
        <h3 style={{ margin: 0 }}>Call attempts per lead, by source</h3>
        <span className="viewsub" style={{ margin: 0 }}>Leads created in the range, split by how many outbound calls each one got. Light = never called, dark = worked hard.</span>
      </div>
      <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap", margin: "10px 0" }}>
        {(["7d", "30d", "month", "last"] as const).map((k) => <button key={k} className="btn ghost" style={{ padding: "4px 10px", fontSize: 12.5 }} onClick={() => onPreset(k)}>{k === "7d" ? "7 days" : k === "30d" ? "30 days" : k === "month" ? "This month" : "Last month"}</button>)}
        <input type="date" className="vmsel" value={start} max={end} onChange={(e) => setStart(e.target.value)} style={{ width: 140 }} />
        <span style={{ color: "var(--text-3)" }}>→</span>
        <input type="date" className="vmsel" value={end} min={start} onChange={(e) => setEnd(e.target.value)} style={{ width: 140 }} />
        {roster && (
          <select className="vmsel" style={{ width: "auto" }} value={rep} onChange={(e) => setRep(e.target.value)}>
            <option value="">All reps</option>
            {roster.map((r) => <option key={r.id} value={String(r.id)}>{r.name}</option>)}
          </select>
        )}
        <label title="Only leads whose contact has a usable phone number — an email-only lead can't be dialed, so it inflates the 0-calls bucket for reasons that aren't effort." style={{ fontSize: 12.5, color: "var(--text-2)", display: "flex", gap: 6, alignItems: "center", cursor: "pointer" }}>
          <input type="checkbox" checked={requirePhone} onChange={(e) => setRequirePhone(e.target.checked)} /> has phone only
        </label>
        <label title="Leave out leads who wrote back — an inbound text from any of their numbers or an inbound email on the deal. Their conversation moved to writing, so call counts understate the work." style={{ fontSize: 12.5, color: "var(--text-2)", display: "flex", gap: 6, alignItems: "center", cursor: "pointer" }}>
          <input type="checkbox" checked={exclReplied} onChange={(e) => setExclReplied(e.target.checked)} /> hide replied
        </label>
        <label style={{ marginLeft: "auto", fontSize: 12.5, color: "var(--text-3)", display: "flex", gap: 6, alignItems: "center" }}>
          min leads <input className="vmsel" type="number" min={1} value={minLeads} onChange={(e) => setMinLeads(Math.max(1, Number(e.target.value) || 1))} style={{ width: 64, padding: "3px 6px" }} />
        </label>
      </div>
      {err && <div style={{ color: "var(--crit)", fontSize: 13 }}>{err}</div>}
      {!data && !err && <div className="viewsub">Loading…</div>}
      {data && t && (
        <>
          <div style={{ display: "flex", gap: 14, flexWrap: "wrap", fontSize: 12.5, color: "var(--text-2)", marginBottom: 10 }}>
            {BUCKETS.map((b) => <span key={b.key}><span style={{ display: "inline-block", width: 10, height: 10, borderRadius: 3, background: b.color, marginRight: 5, verticalAlign: -1, border: b.key === "n0" ? "1px solid var(--border-soft)" : undefined }} />{b.label} <b>{pct(Number(t[b.key]), t.leads)}%</b></span>)}
            <span style={{ marginLeft: "auto", color: "var(--text-3)" }}>all sources: {t.leads.toLocaleString()} leads · {t.avgCalls} calls/lead · talked to {pct(t.connected, t.leads)}%</span>
          </div>
          {rows.length === 0 ? <div className="viewsub">No sources with ≥ {minLeads} leads in the range.</div> : (
            <div style={{ display: "grid", gridTemplateColumns: "minmax(140px, 200px) 1fr 70px 80px 80px", gap: "6px 12px", alignItems: "center", fontSize: 13 }}>
              <div style={{ fontSize: 11.5, color: "var(--text-3)", fontWeight: 600 }}>Source</div>
              <div style={{ fontSize: 11.5, color: "var(--text-3)", fontWeight: 600 }}>Leads by calls received</div>
              <div style={{ fontSize: 11.5, color: "var(--text-3)", fontWeight: 600, textAlign: "right" }}>Leads</div>
              <div style={{ fontSize: 11.5, color: "var(--text-3)", fontWeight: 600, textAlign: "right" }}>Calls / lead</div>
              <div style={{ fontSize: 11.5, color: "var(--text-3)", fontWeight: 600, textAlign: "right" }}>Talked</div>
              {rows.map((r) => (
                <div key={r.source} style={{ display: "contents" }}>
                  <div style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={r.source}>{r.source}</div>
                  <div style={{ display: "flex", height: 20, borderRadius: 6, overflow: "hidden", border: "1px solid var(--border-soft)", gap: 1, background: "var(--surface-2)" }}>
                    {BUCKETS.map((b) => { const n = Number(r[b.key]); return n > 0 ? <div key={b.key} title={`${r.source} · ${b.label}: ${n} of ${r.leads} leads (${pct(n, r.leads)}%)`} style={{ width: `${(100 * n) / r.leads}%`, background: b.color, minWidth: 2, display: "flex", alignItems: "center", justifyContent: "center", fontSize: 10.5, color: b.key === "n0" || b.key === "n1" ? "var(--text-1)" : "#fff" }}>{pct(n, r.leads) >= 12 ? `${pct(n, r.leads)}%` : ""}</div> : null; })}
                  </div>
                  <div style={{ textAlign: "right", fontVariantNumeric: "tabular-nums" }}>{r.leads.toLocaleString()}</div>
                  <div style={{ textAlign: "right", fontVariantNumeric: "tabular-nums", fontWeight: 700 }} title={`median ${r.medianCalls}`}>{r.avgCalls.toFixed(1)}</div>
                  <div style={{ textAlign: "right", fontVariantNumeric: "tabular-nums", color: pct(r.connected, r.leads) >= 20 ? "var(--good)" : undefined }}>{pct(r.connected, r.leads)}%</div>
                </div>
              ))}
            </div>
          )}
          <div style={{ fontSize: 11.5, color: "var(--text-3)", marginTop: 10 }}>A call = any outbound dial on the deal (answered or not). Talked = at least one call the transcript classified as a real conversation (voicemail and screener pickups don't count). Hover a segment for counts.</div>
        </>
      )}
    </div>
  );
}
