"use client";

import { useEffect, useState } from "react";

interface Weight {
  rep_id: string; name: string; pipedrive_user_id: number | null; window_days: number;
  leads: number; attempted: number; contacted: number; untouched: number;
  attempt_rate: number | null; contact_rate: number | null; score: number | null; backlog_factor: number;
  raw_share: number; share: number; away: boolean; blended: boolean; details: { days?: string[]; awayDays?: string[]; teamDark?: string[] };
}
interface Cfg { enabled: boolean; attempt_weight: number; contact_weight: number; floor: number; ceiling: number; backlog_full: number; backlog_half: number; min_leads: number; working_days: number }
interface Data {
  config: Cfg; computedOn: string | null; weights: Weight[];
  engines: { label: string; total: number; byRep: Record<string, number> }[];
  away: { rep_id: string; start_date: string; end_date: string | null; reason: string | null; reps: { name: string } | null }[];
}

const pct = (v: number | null | undefined) => (v == null ? "—" : `${Math.round(v * 100)}%`);

/** Settings → Intake: weighted lead routing — shares, inputs, per-engine preview, the on/off switch. */
export function RoutingPanel() {
  const [data, setData] = useState<Data | null>(null);
  const [cfg, setCfg] = useState<Cfg | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [armed, setArmed] = useState(false);
  const load = () => fetch("/api/admin/routing").then((r) => r.json()).then((d) => { setData(d); setCfg(d.config); }).catch(() => {});
  useEffect(() => { void load(); }, []);
  const post = async (body: Record<string, unknown>, note: string) => {
    setBusy(true);
    const r = await fetch("/api/admin/routing", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const d = await r.json().catch(() => ({}));
    setBusy(false); setArmed(false);
    setMsg(r.ok ? note : d.error ?? "Failed");
    setTimeout(() => setMsg(null), 4000);
    void load();
  };
  if (!data || !cfg) return <div className="card" style={{ maxWidth: 680, marginTop: 18 }}><h3 style={{ margin: 0 }}>⚖️ Lead routing</h3><div className="viewsub">Loading…</div></div>;
  const byPd = new Map(data.weights.map((w) => [String(w.pipedrive_user_id), w]));
  const th: React.CSSProperties = { textAlign: "right", fontSize: 11.5, color: "var(--text-3)", fontWeight: 600, padding: "4px 6px", borderBottom: "1px solid var(--border-soft)", whiteSpace: "nowrap" };
  const td: React.CSSProperties = { textAlign: "right", padding: "5px 6px", borderBottom: "1px solid var(--border-soft)", fontSize: 13, fontVariantNumeric: "tabular-nums", whiteSpace: "nowrap" };
  const num = (k: keyof Cfg, label: string, step = 0.05, asPct = true) => (
    <label style={{ fontSize: 12.5, color: "var(--text-3)" }}>
      {label}
      <input className="vmsel" type="number" step={step} style={{ display: "block", marginTop: 3, width: 80 }} value={asPct ? Math.round((cfg[k] as number) * 100) : (cfg[k] as number)}
        onChange={(e) => setCfg({ ...cfg, [k]: asPct ? Number(e.target.value) / 100 : Number(e.target.value) })} />
    </label>
  );
  return (
    <div className="card" style={{ maxWidth: 820, marginTop: 18 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
        <h3 style={{ margin: 0 }}>⚖️ Lead routing {cfg.enabled ? <span style={{ color: "var(--good)", fontSize: 13 }}>· weighted ON</span> : <span style={{ color: "var(--text-3)", fontSize: 13 }}>· preview (equal rotation in effect)</span>}</h3>
        <span style={{ marginLeft: "auto", fontSize: 12.5, color: "var(--text-3)" }}>{data.computedOn ? `shares computed ${data.computedOn}` : "not computed yet"}</span>
        <button className="btn ghost" style={{ padding: "3px 10px", fontSize: 12.5 }} disabled={busy} onClick={() => void post({ recompute: true }, "✓ Recomputed")}>↻ Recompute now</button>
      </div>
      <p className="viewsub" style={{ marginTop: 4 }}>
        New leads go to the reps who work them. Share = {Math.round(cfg.attempt_weight * 100)}% attempt rate + {Math.round(cfg.contact_weight * 100)}% contact rate over the last {cfg.working_days} working days (away days and team-dark days skipped),
        × a backlog factor (full at ≤{cfg.backlog_full} untouched recent leads, half at ≤{cfg.backlog_half}, a quarter above), clamped to {Math.round(cfg.floor * 100)}–{Math.round(cfg.ceiling * 100)}%. Under {cfg.min_leads} leads → blended toward the team average. Away reps keep their last share frozen. Applied inside each engine as a deterministic weighted rotation. <b>Hot List Import is excluded</b> from the numbers and stays on plain round-robin.
      </p>

      <table style={{ width: "100%", borderCollapse: "collapse", marginBottom: 10 }}>
        <thead><tr>
          <th style={{ ...th, textAlign: "left" }}>Rep</th><th style={th}>Share</th><th style={th}>Leads</th><th style={th}>Attempted</th><th style={th}>Contacted</th><th style={th}>Untouched (7d)</th><th style={th}>Backlog ×</th><th style={th}>Days</th><th style={{ ...th, textAlign: "left" }}>Notes</th>
        </tr></thead>
        <tbody>
          {data.weights.map((w) => (
            <tr key={w.rep_id} style={w.away ? { opacity: 0.6 } : undefined}>
              <td style={{ ...td, textAlign: "left" }}><b>{w.name}</b></td>
              <td style={{ ...td, fontSize: 17, fontWeight: 800 }}>{pct(w.share)}</td>
              <td style={td}>{w.leads}</td>
              <td style={td}>{w.attempted} <span style={{ color: "var(--text-3)" }}>{pct(w.attempt_rate)}</span></td>
              <td style={td}>{w.contacted} <span style={{ color: "var(--text-3)" }}>{pct(w.contact_rate)}</span></td>
              <td style={{ ...td, color: w.backlog_factor < 1 ? "var(--crit)" : undefined }}>{w.untouched}</td>
              <td style={td}>{w.backlog_factor}</td>
              <td style={td}>{w.window_days}</td>
              <td style={{ ...td, textAlign: "left", color: "var(--text-3)", whiteSpace: "normal" }}>
                {w.away ? "🌴 away — share frozen · " : ""}{w.blended ? `blended (under ${cfg.min_leads} leads) · ` : ""}{w.details?.awayDays?.length ? `${w.details.awayDays.length} away day${w.details.awayDays.length === 1 ? "" : "s"} skipped` : ""}
              </td>
            </tr>
          ))}
          {data.weights.length === 0 && <tr><td colSpan={9} style={{ ...td, textAlign: "left", color: "var(--text-3)" }}>No shares yet — click Recompute now.</td></tr>}
        </tbody>
      </table>

      {data.engines.length > 0 && (
        <>
          <div style={{ fontSize: 13, fontWeight: 650, margin: "6px 0 4px" }}>Last 7 days per engine — actual split vs what the shares would send</div>
          <table style={{ width: "100%", borderCollapse: "collapse", marginBottom: 10 }}>
            <thead><tr><th style={{ ...th, textAlign: "left" }}>Engine</th><th style={th}>Leads</th>{data.weights.map((w) => <th key={w.rep_id} style={th}>{w.name.split(" ")[0]}</th>)}</tr></thead>
            <tbody>
              {data.engines.map((e) => (
                <tr key={e.label}>
                  <td style={{ ...td, textAlign: "left" }}>{e.label}</td>
                  <td style={td}>{e.total}</td>
                  {data.weights.map((w) => {
                    const actual = e.byRep[String(w.pipedrive_user_id)] ?? 0;
                    const would = Math.round(e.total * w.share);
                    return <td key={w.rep_id} style={td}>{actual} <span style={{ color: would > actual ? "var(--good)" : would < actual ? "var(--crit)" : "var(--text-3)" }}>→ {would}</span></td>;
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}

      {data.away.length > 0 && (
        <div style={{ fontSize: 12.5, color: "var(--text-2)", marginBottom: 8 }}>
          🌴 Away: {data.away.map((a, i) => <span key={i} style={{ marginRight: 10 }}>{a.reps?.name?.split(" ")[0] ?? a.rep_id} {a.start_date}{a.end_date ? ` – ${a.end_date}` : "+"}{a.reason ? ` (${a.reason})` : ""}</span>)}
        </div>
      )}

      <div style={{ display: "flex", gap: 12, flexWrap: "wrap", alignItems: "flex-end", borderTop: "1px solid var(--border-soft)", paddingTop: 10 }}>
        {num("attempt_weight", "Attempt weight %")}
        {num("contact_weight", "Contact weight %")}
        {num("floor", "Floor %")}
        {num("ceiling", "Ceiling %")}
        {num("backlog_full", "Backlog full ≤", 1, false)}
        {num("backlog_half", "Backlog half ≤", 1, false)}
        {num("min_leads", "Min leads", 1, false)}
        {num("working_days", "Working days", 1, false)}
        <button className="btn ghost" style={{ padding: "6px 12px", fontSize: 13 }} disabled={busy} onClick={() => void post({ config: cfg }, "✓ Settings saved and shares recomputed")}>Save settings</button>
        {cfg.enabled ? (
          <button className="btn ghost" style={{ padding: "6px 12px", fontSize: 13, color: "var(--crit)" }} disabled={busy} onClick={() => void post({ config: { enabled: false } }, "✓ Back to equal rotation")}>Switch back to equal rotation</button>
        ) : (
          <button className="btn primary" style={{ padding: "6px 12px", fontSize: 13 }} disabled={busy} onClick={() => { if (!armed) return setArmed(true); void post({ config: { enabled: true } }, "✓ Weighted routing is ON"); }}>
            {armed ? "Really switch on? New leads will follow these shares" : "Turn weighted routing on"}
          </button>
        )}
        {msg && <span style={{ fontSize: 12.5, color: "var(--good)" }}>{msg}</span>}
      </div>
    </div>
  );
}
