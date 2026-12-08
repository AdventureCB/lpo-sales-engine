"use client";

import { useCallback, useEffect, useState } from "react";

/**
 * My Focus — a rep's private read of the primary KPI (Kyle 12/8): spend ≥80%
 * of your own observed day on sales work. Admin-only while it's dialed in:
 * admins pick a rep to preview exactly what that rep will see.
 */
interface Row {
  name: string; observedS: number; productiveS: number; productivePct: number | null; engagedS: number; talkingS: number; inboundTalkS: number; dialingS: number;
  idleS: number; awayS: number; salesSurfaceS: number; nonSalesS: number; dials: number; connects: number;
  surfaces: Record<string, number>; tools: Record<string, number>; away: Record<string, number>;
  actions: { emails: number; texts: number; notes: number; scheduled: number }; firstAt: string | null; lastAt: string | null; avgViewS: number | null; avgWrapS: number | null; cycles: number;
}
interface Data { date: string; rep: string; enabled: boolean; target: number; callHours: number; today: Row | null; trend: { date: string; pct: number | null; productiveS: number; observedS: number; engagedS: number; idleS: number }[]; reps?: { name: string; email: string }[]; previewing: boolean }

const hm = (s: number) => { const h = Math.floor(s / 3600), m = Math.round((s % 3600) / 60); return h ? `${h}h ${String(m).padStart(2, "0")}m` : `${m}m`; };
const pct = (p: number | null) => (p == null ? "—" : `${Math.round(p * 100)}%`);
const clock = (iso: string | null) => (iso ? new Date(iso).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) : "—");
const SURF: Record<string, string> = { "/dialer": "Dialer", "/crm/deal": "Deal pages", "/crm": "CRM list", "/lists": "Sprint lists", "/hot-list": "Hot list", "/texts": "Texts", "/inbox": "Gorgias", "/outbox": "Outbox", "/demo-finder": "Demo finder", "/calendar": "Calendar", "/scoreboard": "Scoreboard", "/settings": "Settings", "/analytics": "Analytics", "/tools": "Tools" };
const label = (k: string) => SURF[k] ?? k.replace(/^\//, "");

export function FocusDashboard({ isAdmin, me }: { isAdmin: boolean; me: string }) {
  // Deep links from the KPI page: /focus?rep=<email>&date=YYYY-MM-DD
  const [rep, setRep] = useState<string>(() => { try { const q = new URLSearchParams(window.location.search); return q.get("rep") ?? localStorage.getItem("focusPreviewRep") ?? ""; } catch { return ""; } });
  const [date, setDate] = useState<string>(() => { try { return new URLSearchParams(window.location.search).get("date") ?? ""; } catch { return ""; } });
  const [data, setData] = useState<Data | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const load = useCallback(() => {
    const q = new URLSearchParams(); if (isAdmin && rep) q.set("rep", rep); if (date) q.set("date", date);
    fetch(`/api/me/focus?${q}`).then(async (r) => { const d = await r.json(); if (!r.ok) throw new Error(d.error ?? `HTTP ${r.status}`); return d; }).then((d) => { setData(d); setErr(null); if (!rep && d.rep) setRep(d.rep); }).catch((e) => setErr(e.message));
  }, [isAdmin, rep, date]);
  useEffect(() => { void load(); const iv = setInterval(() => { if (!document.hidden) void load(); }, 120_000); return () => clearInterval(iv); }, [load]);
  useEffect(() => { try { if (rep) localStorage.setItem("focusPreviewRep", rep); } catch {} }, [rep]);

  const t = data?.today ?? null;
  const target = data?.target ?? 0.8;
  const p = t?.productivePct ?? null;
  const met = p != null && p >= target;
  const color = p == null ? "var(--text-3)" : p >= target ? "var(--good)" : p >= target - 0.15 ? "var(--warn)" : "var(--crit)";
  const neededS = t && p != null && p < target ? Math.max(0, Math.ceil((target * t.observedS - t.productiveS) / (1 - target))) : 0; // extra productive seconds needed, if the rest of the day is productive
  const blocks = t ? [
    { k: "talk", label: "On the phone", s: t.talkingS + t.dialingS, color: "#4cc44c" },
    { k: "sales", label: "Sales work (deal pages, dialer, texts, Gorgias…)", s: t.salesSurfaceS + (t.engagedS - t.talkingS - t.dialingS), color: "#4a94ec" },
    { k: "tools", label: "Ops / tools", s: Object.values(t.tools ?? {}).reduce((a, v) => a + v, 0), color: "#5a8bd6" },
    { k: "away", label: "Away from desk (logged)", s: t.awayS, color: "#c99a3a" },
    { k: "nonsales", label: "Non-sales pages", s: t.nonSalesS, color: "#9c9285" },
    { k: "idle", label: "Idle", s: t.idleS, color: "rgba(150,140,125,0.35)" },
  ].filter((b) => b.s > 0) : [];
  const total = blocks.reduce((a, b) => a + b.s, 0) || 1;

  return (
    <div>
      <div style={{ display: "flex", alignItems: "baseline", gap: 12, flexWrap: "wrap", marginBottom: 14 }}>
        <h2 style={{ margin: 0 }}>My Focus</h2>
        <span className="viewsub" style={{ margin: 0 }}>Goal: {Math.round(target * 100)}% of your day on sales work · phone time is the most valuable part of it</span>
        <span style={{ marginLeft: "auto", display: "flex", gap: 8, alignItems: "center" }}>
          {isAdmin && data?.reps && (
            <select className="vmsel" style={{ width: "auto" }} value={rep} onChange={(e) => setRep(e.target.value)} title="Preview a rep's view">
              {data.reps.map((r) => <option key={r.email} value={r.email}>{r.name}</option>)}
            </select>
          )}
          <input className="vmsel" type="date" style={{ width: "auto" }} value={date || data?.date || ""} onChange={(e) => setDate(e.target.value)} />
        </span>
      </div>
      {isAdmin && (
        <div className="viewsub" style={{ marginTop: -6, marginBottom: 12 }}>
          {data?.enabled ? "Reps can see their own page." : "Admin preview — reps don't see this yet (switch it on from the Engagement page when it's dialed in)."}{data?.previewing ? ` Previewing ${data.rep}.` : ""}
        </div>
      )}
      {err && <p className="viewsub" style={{ color: "var(--crit)" }}>{err}</p>}
      {!data && !err && <p className="viewsub">Loading…</p>}

      {data && (
        <>
          <div className="card" style={{ padding: "18px 20px", marginBottom: 14 }}>
            <div style={{ display: "flex", alignItems: "baseline", gap: 14, flexWrap: "wrap" }}>
              <span style={{ fontSize: 44, fontWeight: 800, color, lineHeight: 1 }}>{pct(p)}</span>
              <span style={{ fontSize: 14, color: "var(--text-2)" }}>
                {t ? <>of your day on sales work · {hm(t.productiveS)} of {hm(t.observedS)} observed{t.firstAt ? ` (${clock(t.firstAt)}–${clock(t.lastAt)})` : ""}</> : "Nothing recorded for this day yet."}
              </span>
              {t && p != null && (
                <span style={{ marginLeft: "auto", fontSize: 13.5, color: met ? "var(--good)" : "var(--text-2)" }}>
                  {met ? "✓ On goal" : neededS > 0 ? `${hm(neededS)} more productive time to reach ${Math.round(target * 100)}%` : ""}
                </span>
              )}
            </div>
            {t && (
              <>
                <div style={{ height: 10, borderRadius: 6, background: "var(--surface-2)", margin: "12px 0 6px", overflow: "hidden", position: "relative" }}>
                  <div style={{ width: `${Math.min(100, (p ?? 0) * 100)}%`, height: "100%", background: color, borderRadius: 6 }} />
                  <div style={{ position: "absolute", left: `${target * 100}%`, top: -2, bottom: -2, width: 2, background: "var(--text-1)", opacity: 0.6 }} title={`${Math.round(target * 100)}% goal`} />
                </div>
                <div style={{ display: "flex", height: 22, borderRadius: 6, overflow: "hidden", border: "1px solid var(--border-soft)", marginTop: 12 }}>
                  {blocks.map((b) => <div key={b.k} title={`${b.label}: ${hm(b.s)}`} style={{ width: `${(b.s / total) * 100}%`, background: b.color, minWidth: 2 }} />)}
                </div>
                <div style={{ display: "flex", gap: 14, flexWrap: "wrap", marginTop: 8, fontSize: 12.5, color: "var(--text-2)" }}>
                  {blocks.map((b) => <span key={b.k}><span style={{ display: "inline-block", width: 10, height: 10, borderRadius: 3, background: b.color, marginRight: 5, verticalAlign: -1 }} />{b.label} <b>{hm(b.s)}</b></span>)}
                </div>
              </>
            )}
          </div>

          {t && (
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: 12, marginBottom: 14 }}>
              <div className="card" style={{ padding: "14px 16px" }}>
                <div className="viewsub" style={{ margin: 0 }}>Phone time (goal {data.callHours}h)</div>
                <div style={{ fontSize: 26, fontWeight: 800, color: t.engagedS >= data.callHours * 3600 ? "var(--good)" : "var(--text-1)" }}>{hm(t.engagedS)}</div>
                <div style={{ fontSize: 12.5, color: "var(--text-3)" }}>{hm(t.talkingS)} talking · {t.dials} dials · {t.connects} connects</div>
              </div>
              <div className="card" style={{ padding: "14px 16px" }}>
                <div className="viewsub" style={{ margin: 0 }}>Idle</div>
                <div style={{ fontSize: 26, fontWeight: 800, color: t.idleS > 0.25 * t.observedS ? "var(--crit)" : "var(--text-1)" }}>{hm(t.idleS)}</div>
                <div style={{ fontSize: 12.5, color: "var(--text-3)" }}>Time nothing was happening. In a meeting or the showroom? Use <b>Away from desk</b> so it counts.</div>
              </div>
              <div className="card" style={{ padding: "14px 16px" }}>
                <div className="viewsub" style={{ margin: 0 }}>Per call</div>
                <div style={{ fontSize: 26, fontWeight: 800 }}>{t.avgViewS != null ? `${Math.round(t.avgViewS)}s` : "—"} <span style={{ fontSize: 13, color: "var(--text-3)", fontWeight: 500 }}>review → dial</span></div>
                <div style={{ fontSize: 12.5, color: "var(--text-3)" }}>{t.avgWrapS != null ? `${Math.round(t.avgWrapS)}s wrap-up` : "no wrap-up data"} · {t.cycles} cycles</div>
              </div>
              <div className="card" style={{ padding: "14px 16px" }}>
                <div className="viewsub" style={{ margin: 0 }}>Produced</div>
                <div style={{ fontSize: 26, fontWeight: 800 }}>{t.actions.texts + t.actions.emails}</div>
                <div style={{ fontSize: 12.5, color: "var(--text-3)" }}>{t.actions.texts} texts · {t.actions.emails} emails · {t.actions.scheduled} scheduled</div>
              </div>
            </div>
          )}

          {t && Object.keys(t.surfaces).length > 0 && (
            <div className="card" style={{ padding: "14px 16px", marginBottom: 14 }}>
              <div className="viewsub" style={{ margin: "0 0 8px" }}>Where the non-call time went</div>
              <div style={{ display: "flex", gap: 10, flexWrap: "wrap", fontSize: 13 }}>
                {Object.entries(t.surfaces).sort((a, b) => b[1] - a[1]).slice(0, 10).map(([k, s]) => <span key={k} className="tx-chip" style={{ padding: "3px 9px", fontSize: 12.5 }}>{label(k)} <b>{hm(s)}</b></span>)}
                {Object.entries(t.tools ?? {}).map(([k, s]) => <span key={k} className="tx-chip" style={{ padding: "3px 9px", fontSize: 12.5 }}>🧰 {k} <b>{hm(s)}</b></span>)}
                {Object.entries(t.away ?? {}).map(([k, s]) => <span key={k} className="tx-chip" style={{ padding: "3px 9px", fontSize: 12.5 }}>☕ {k} <b>{hm(s)}</b></span>)}
              </div>
            </div>
          )}

          {data.trend.length > 0 && (
            <div className="card" style={{ padding: "14px 16px" }}>
              <div className="viewsub" style={{ margin: "0 0 10px" }}>Last {data.trend.length} working days · bar = productive share, line = {Math.round(target * 100)}% goal</div>
              <div style={{ position: "relative", display: "flex", gap: 8, alignItems: "flex-end", height: 90 }}>
                <div style={{ position: "absolute", left: 0, right: 0, bottom: `${target * 80}px`, borderTop: "1px dashed var(--text-3)", opacity: 0.6 }} />
                {data.trend.map((d) => {
                  const v = d.pct ?? 0;
                  return (
                    <div key={d.date} title={`${d.date}: ${pct(d.pct)} · ${hm(d.productiveS)} of ${hm(d.observedS)} · ${hm(d.engagedS)} on the phone · ${hm(d.idleS)} idle`} style={{ flex: 1, textAlign: "center" }}>
                      <div style={{ height: Math.max(3, v * 80), borderRadius: 4, background: v >= target ? "var(--good)" : v >= target - 0.15 ? "var(--warn)" : "var(--accent-2)" }} />
                      <div style={{ fontSize: 10, color: "var(--text-3)", marginTop: 3 }}>{new Date(`${d.date}T12:00:00Z`).toLocaleDateString([], { weekday: "narrow" })}</div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}
