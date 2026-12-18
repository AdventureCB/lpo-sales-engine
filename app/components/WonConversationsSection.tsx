"use client";

import { useEffect, useState } from "react";

/**
 * Funnel health → "How many conversations does a sale take?" (Kyle 12/18).
 * Cohort = lead source; each bar splits that source's WON deals by how many
 * real phone conversations happened before the sale (0 / 1 / 2 / 3–4 / 5+),
 * with the average, the dials it took, and days from lead to close alongside.
 * Won deals are selected by sale date.
 */
interface Row { source: string; won: number; convos: number; avgConvos: number; medianConvos: number; n0: number; n1: number; n2: number; n34: number; n5p: number; dials: number; avgDials: number; avgDays: number }
interface Report { start: string; end: string; sources: Row[]; totals: Row & { avgConvos: number; avgDials: number } }

const localDate = (d: Date) => new Intl.DateTimeFormat("en-CA").format(d);
// One hue (green = talked), light → dark = more conversations; 0 stays neutral.
const BUCKETS: { key: keyof Row; label: string; color: string }[] = [
  { key: "n0", label: "0 conversations", color: "rgba(150,140,125,0.28)" },
  { key: "n1", label: "1", color: "#a9dcae" },
  { key: "n2", label: "2", color: "#6cc17a" },
  { key: "n34", label: "3–4", color: "#3a9a4d" },
  { key: "n5p", label: "5+", color: "#1f6b31" },
];

export function WonConversationsSection({ roster, excludeHotlist }: { roster?: { id: number; name: string; email: string | null }[]; excludeHotlist: boolean }) {
  const [start, setStart] = useState(() => localDate(new Date(Date.now() - 89 * 86_400_000)));
  const [end, setEnd] = useState(() => localDate(new Date()));
  const [rep, setRep] = useState("");
  const [data, setData] = useState<Report | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [minWon, setMinWon] = useState(3);
  useEffect(() => {
    if (!start || !end || start > end) return;
    setErr(null);
    fetch(`/api/admin/ad-roi/won-conversations?start=${start}&end=${end}${rep ? `&rep=${rep}` : ""}&exclHotlist=${excludeHotlist ? 1 : 0}`)
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
      .then(setData)
      .catch((e) => setErr(String(e)));
  }, [start, end, rep, excludeHotlist]);
  const onPreset = (which: "30d" | "90d" | "month" | "last" | "ytd") => {
    const now = new Date();
    if (which === "month") { setStart(localDate(new Date(now.getFullYear(), now.getMonth(), 1))); setEnd(localDate(now)); return; }
    if (which === "last") { setStart(localDate(new Date(now.getFullYear(), now.getMonth() - 1, 1))); setEnd(localDate(new Date(now.getFullYear(), now.getMonth(), 0))); return; }
    if (which === "ytd") { setStart(localDate(new Date(now.getFullYear(), 0, 1))); setEnd(localDate(now)); return; }
    setStart(localDate(new Date(now.getTime() - (which === "30d" ? 29 : 89) * 86_400_000))); setEnd(localDate(now));
  };
  const rows = (data?.sources ?? []).filter((r) => r.won >= minWon);
  const t = data?.totals;
  const pct = (n: number, d: number) => (d ? Math.round((100 * n) / d) : 0);
  return (
    <div className="card" style={{ marginBottom: 16 }}>
      <div style={{ display: "flex", alignItems: "baseline", gap: 12, flexWrap: "wrap" }}>
        <h3 style={{ margin: 0 }}>Conversations before a won deal, by source</h3>
        <span className="viewsub" style={{ margin: 0 }}>Deals sold in the range, split by how many real phone conversations happened before the sale. Grey = closed without ever talking.</span>
      </div>
      <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap", margin: "10px 0" }}>
        {(["30d", "90d", "month", "last", "ytd"] as const).map((k) => <button key={k} className="btn ghost" style={{ padding: "4px 10px", fontSize: 12.5 }} onClick={() => onPreset(k)}>{k === "30d" ? "30 days" : k === "90d" ? "90 days" : k === "month" ? "This month" : k === "last" ? "Last month" : "Year to date"}</button>)}
        <input type="date" className="vmsel" value={start} max={end} onChange={(e) => setStart(e.target.value)} style={{ width: 140 }} />
        <span style={{ color: "var(--text-3)" }}>→</span>
        <input type="date" className="vmsel" value={end} min={start} onChange={(e) => setEnd(e.target.value)} style={{ width: 140 }} />
        {roster && (
          <select className="vmsel" style={{ width: "auto" }} value={rep} onChange={(e) => setRep(e.target.value)}>
            <option value="">All reps</option>
            {roster.map((r) => <option key={r.id} value={String(r.id)}>{r.name}</option>)}
          </select>
        )}
        <label style={{ marginLeft: "auto", fontSize: 12.5, color: "var(--text-3)", display: "flex", gap: 6, alignItems: "center" }}>
          min won <input className="vmsel" type="number" min={1} value={minWon} onChange={(e) => setMinWon(Math.max(1, Number(e.target.value) || 1))} style={{ width: 64, padding: "3px 6px" }} />
        </label>
      </div>
      {err && <div style={{ color: "var(--crit)", fontSize: 13 }}>{err}</div>}
      {!data && !err && <div className="viewsub">Loading…</div>}
      {data && t && (
        <>
          <div style={{ display: "flex", gap: 14, flexWrap: "wrap", fontSize: 12.5, color: "var(--text-2)", marginBottom: 10 }}>
            {BUCKETS.map((b) => <span key={b.key}><span style={{ display: "inline-block", width: 10, height: 10, borderRadius: 3, background: b.color, marginRight: 5, verticalAlign: -1, border: b.key === "n0" ? "1px solid var(--border-soft)" : undefined }} />{b.label} <b>{pct(Number(t[b.key]), t.won)}%</b></span>)}
            <span style={{ marginLeft: "auto", color: "var(--text-3)" }}>all sources: {t.won.toLocaleString()} won · {t.avgConvos} conversations per sale · {t.avgDials} dials per sale</span>
          </div>
          {rows.length === 0 ? <div className="viewsub">No sources with ≥ {minWon} won deals in the range.</div> : (
            <div style={{ display: "grid", gridTemplateColumns: "minmax(140px, 200px) 1fr 60px 90px 80px 90px", gap: "6px 12px", alignItems: "center", fontSize: 13 }}>
              <div style={{ fontSize: 11.5, color: "var(--text-3)", fontWeight: 600 }}>Source</div>
              <div style={{ fontSize: 11.5, color: "var(--text-3)", fontWeight: 600 }}>Won deals by conversations before the sale</div>
              <div style={{ fontSize: 11.5, color: "var(--text-3)", fontWeight: 600, textAlign: "right" }}>Won</div>
              <div style={{ fontSize: 11.5, color: "var(--text-3)", fontWeight: 600, textAlign: "right" }} title="Average (median in the tooltip)">Convos / sale</div>
              <div style={{ fontSize: 11.5, color: "var(--text-3)", fontWeight: 600, textAlign: "right" }}>Dials / sale</div>
              <div style={{ fontSize: 11.5, color: "var(--text-3)", fontWeight: 600, textAlign: "right" }} title="Average days from lead creation to the sale">Days to close</div>
              {rows.map((r) => (
                <div key={r.source} style={{ display: "contents" }}>
                  <div style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={r.source}>{r.source}</div>
                  <div style={{ display: "flex", height: 20, borderRadius: 6, overflow: "hidden", border: "1px solid var(--border-soft)", gap: 1, background: "var(--surface-2)" }}>
                    {BUCKETS.map((b) => { const n = Number(r[b.key]); return n > 0 ? <div key={b.key} title={`${r.source} · ${b.label === "0 conversations" ? "no conversation" : `${b.label} conversation${b.label === "1" ? "" : "s"}`}: ${n} of ${r.won} won (${pct(n, r.won)}%)`} style={{ width: `${(100 * n) / r.won}%`, background: b.color, minWidth: 2, display: "flex", alignItems: "center", justifyContent: "center", fontSize: 10.5, color: b.key === "n0" || b.key === "n1" ? "var(--text-1)" : "#fff" }}>{pct(n, r.won) >= 12 ? `${pct(n, r.won)}%` : ""}</div> : null; })}
                  </div>
                  <div style={{ textAlign: "right", fontVariantNumeric: "tabular-nums" }}>{r.won.toLocaleString()}</div>
                  <div style={{ textAlign: "right", fontVariantNumeric: "tabular-nums", fontWeight: 700 }} title={`median ${r.medianConvos}`}>{r.avgConvos.toFixed(1)}</div>
                  <div style={{ textAlign: "right", fontVariantNumeric: "tabular-nums" }}>{r.avgDials.toFixed(1)}</div>
                  <div style={{ textAlign: "right", fontVariantNumeric: "tabular-nums", color: "var(--text-2)" }}>{Number.isFinite(r.avgDays) ? r.avgDays : "—"}</div>
                </div>
              ))}
            </div>
          )}
          <div style={{ fontSize: 11.5, color: "var(--text-3)", marginTop: 10 }}>A conversation = a call (either direction) the transcript classified as a real conversation; voicemails and screener pickups don't count. Texts and emails aren't counted here. Dials = outbound calls before the sale. Existing-customer deals are excluded. Hover a segment for counts.</div>
        </>
      )}
    </div>
  );
}
