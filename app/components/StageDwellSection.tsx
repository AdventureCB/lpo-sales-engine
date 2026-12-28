"use client";

import { useEffect, useState } from "react";

/**
 * Funnel health → "What's sitting in Cold / Warm / Hot, and for how long?"
 * (Kyle 12/28). One bar per stage: open deals split by days in the stage
 * (≤7 · 8–14 · 15–30 · 31–60 · 61–90 · 91–180 · 180+), with count, pipeline
 * value, median age and how many were touched this week. Filter by rep.
 */
interface Stage { stage: string; stageId: string | null; deals: number; valueCents: number; medianDays: number | null; oldestDays: number | null; buckets: Record<BucketKey, number>; touched7d: number }
type BucketKey = "d0_7" | "d8_14" | "d15_30" | "d31_60" | "d61_90" | "d91_180" | "d180p";

// One hue, light → dark = longer in stage (age is ordered magnitude).
const BUCKETS: { key: BucketKey; label: string; color: string; dark: boolean }[] = [
  { key: "d0_7", label: "≤ 7 days", color: "#f6e3b4", dark: false },
  { key: "d8_14", label: "8–14", color: "#f0cf85", dark: false },
  { key: "d15_30", label: "15–30", color: "#e4b35a", dark: false },
  { key: "d31_60", label: "31–60", color: "#d2923a", dark: true },
  { key: "d61_90", label: "61–90", color: "#b8712a", dark: true },
  { key: "d91_180", label: "91–180", color: "#92521f", dark: true },
  { key: "d180p", label: "180+", color: "#5e3413", dark: true },
];
const STAGE_TONE: Record<string, string> = { Cold: "#5a9be0", Warm: "#e4a23a", Hot: "#e05a4a" };

export function StageDwellSection({ roster }: { roster?: { id: number; name: string; email: string | null }[] }) {
  const [rep, setRep] = useState("");
  const [data, setData] = useState<{ stages: Stage[] } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    setErr(null);
    fetch(`/api/admin/ad-roi/stage-dwell${rep ? `?rep=${rep}` : ""}`)
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
      .then(setData)
      .catch((e) => setErr(String(e)));
  }, [rep]);
  const pct = (n: number, d: number) => (d ? Math.round((100 * n) / d) : 0);
  const money = (c: number) => `$${Math.round(c / 100).toLocaleString()}`;
  const total = (data?.stages ?? []).reduce((a, s) => a + s.deals, 0);
  return (
    <div className="card" style={{ marginBottom: 16 }}>
      <div style={{ display: "flex", alignItems: "baseline", gap: 12, flexWrap: "wrap" }}>
        <h3 style={{ margin: 0 }}>Qualified pipeline: Cold · Warm · Hot</h3>
        <span className="viewsub" style={{ margin: 0 }}>Open deals in each stage right now, split by how long they've been sitting there. Light = fresh, dark = stale.</span>
        {roster && (
          <select className="vmsel" style={{ width: "auto", marginLeft: "auto" }} value={rep} onChange={(e) => setRep(e.target.value)}>
            <option value="">All reps</option>
            {roster.map((r) => <option key={r.id} value={String(r.id)}>{r.name}</option>)}
          </select>
        )}
      </div>
      {err && <div style={{ color: "var(--crit)", fontSize: 13, marginTop: 8 }}>{err}</div>}
      {!data && !err && <div className="viewsub" style={{ marginTop: 8 }}>Loading…</div>}
      {data && (
        <>
          <div style={{ display: "flex", gap: 14, flexWrap: "wrap", fontSize: 12.5, color: "var(--text-2)", margin: "10px 0" }}>
            {BUCKETS.map((b) => <span key={b.key}><span style={{ display: "inline-block", width: 10, height: 10, borderRadius: 3, background: b.color, marginRight: 5, verticalAlign: -1, border: "1px solid var(--border-soft)" }} />{b.label}</span>)}
            <span style={{ marginLeft: "auto", color: "var(--text-3)" }}>{total.toLocaleString()} open deals across the three stages</span>
          </div>
          <div style={{ display: "grid", gridTemplateColumns: "72px 1fr 64px 90px 90px 96px", gap: "8px 12px", alignItems: "center", fontSize: 13 }}>
            <div style={{ fontSize: 11.5, color: "var(--text-3)", fontWeight: 600 }}>Stage</div>
            <div style={{ fontSize: 11.5, color: "var(--text-3)", fontWeight: 600 }}>Deals by days in stage</div>
            <div style={{ fontSize: 11.5, color: "var(--text-3)", fontWeight: 600, textAlign: "right" }}>Deals</div>
            <div style={{ fontSize: 11.5, color: "var(--text-3)", fontWeight: 600, textAlign: "right" }}>Value</div>
            <div style={{ fontSize: 11.5, color: "var(--text-3)", fontWeight: 600, textAlign: "right" }} title="Median days in the stage (oldest in the tooltip)">Median age</div>
            <div style={{ fontSize: 11.5, color: "var(--text-3)", fontWeight: 600, textAlign: "right" }} title="Deals with any activity in the last 7 days">Touched 7d</div>
            {data.stages.map((s) => (
              <div key={s.stage} style={{ display: "contents" }}>
                <div style={{ fontWeight: 700, display: "flex", alignItems: "center", gap: 6 }}><span style={{ width: 9, height: 9, borderRadius: 999, background: STAGE_TONE[s.stage] ?? "var(--text-3)", display: "inline-block" }} />{s.stage}</div>
                <div style={{ display: "flex", height: 22, borderRadius: 6, overflow: "hidden", border: "1px solid var(--border-soft)", gap: 1, background: "var(--surface-2)" }}>
                  {s.deals === 0 && <div style={{ fontSize: 11.5, color: "var(--text-3)", padding: "2px 8px" }}>none</div>}
                  {BUCKETS.map((b) => { const n = s.buckets[b.key]; return n > 0 ? <div key={b.key} title={`${s.stage} · ${b.label} days: ${n} of ${s.deals} (${pct(n, s.deals)}%)`} style={{ width: `${(100 * n) / s.deals}%`, background: b.color, minWidth: 2, display: "flex", alignItems: "center", justifyContent: "center", fontSize: 10.5, color: b.dark ? "#fff" : "#2a2420" }}>{pct(n, s.deals) >= 10 ? n : ""}</div> : null; })}
                </div>
                <div style={{ textAlign: "right", fontVariantNumeric: "tabular-nums", fontWeight: 700 }}>{s.deals.toLocaleString()}</div>
                <div style={{ textAlign: "right", fontVariantNumeric: "tabular-nums", color: "var(--text-2)" }}>{s.deals ? money(s.valueCents) : "—"}</div>
                <div style={{ textAlign: "right", fontVariantNumeric: "tabular-nums" }} title={s.oldestDays != null ? `oldest ${s.oldestDays} days` : undefined}>{s.medianDays != null ? `${s.medianDays}d` : "—"}</div>
                <div style={{ textAlign: "right", fontVariantNumeric: "tabular-nums", color: s.deals && pct(s.touched7d, s.deals) < 25 ? "var(--crit)" : "var(--text-2)" }}>{s.deals ? `${s.touched7d} · ${pct(s.touched7d, s.deals)}%` : "—"}</div>
              </div>
            ))}
          </div>
          <div style={{ fontSize: 11.5, color: "var(--text-3)", marginTop: 10 }}>Days in stage count from the last stage change (lead creation when a deal predates stage stamps). Touched = any call, text, email, note or task on the deal in the last 7 days. Numbers inside the bars are deal counts; hover for shares.</div>
        </>
      )}
    </div>
  );
}
