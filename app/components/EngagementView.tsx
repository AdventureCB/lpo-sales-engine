"use client";

import { useCallback, useEffect, useState } from "react";

/**
 * Admin-only engagement dashboard: per-rep daily time split into
 * dialing / talking / between-calls / other / idle, engaged total vs the
 * 4-hour KPI, and a 7-day engaged trend. Data = call_events (authoritative
 * talk/dial) + client activity intervals; idle is the uncovered gap.
 */

interface RepRow {
  repId: string;
  name: string;
  email: string;
  dialingS: number;
  talkingS: number;
  inboundTalkS: number;
  betweenS: number;
  otherS: number;
  idleS: number;
  engagedS: number;
  firstAt: string | null;
  lastAt: string | null;
  dials: number;
  connects: number;
  surfaces?: Record<string, number>;
  tools?: Record<string, number>;
  actions?: { emails: number; texts: number; notes: number; scheduled: number };
  cycles?: number;
  avgViewS?: number | null;
  avgWrapS?: number | null;
  awayS?: number;
  away?: Record<string, number>;
  awaySessions?: { reason: string; note: string | null; startedAt: string; endedAt: string | null; s: number }[];
  observedS?: number; productiveS?: number; salesSurfaceS?: number; nonSalesS?: number; productivePct?: number | null;
}
const AWAY_META: Record<string, { label: string; color: string }> = {
  meeting: { label: "🗓 Meeting", color: "#c99a3a" },
  showroom: { label: "🚙 Show room", color: "#e0b45a" },
  other: { label: "⏱ Away (other)", color: "#a8863a" },
};

const COLORS = {
  talking: "#4cc44c",
  dialing: "#d95b31",
  between: "#4a94ec",
  other: "#9c9285",
  idle: "rgba(150,140,125,0.25)",
};

// Surface → human label + shade. The between/other block splits by WHERE the
// non-call time went; unlisted surfaces fall back to their path + grey.
const SURFACES: Record<string, { label: string; color: string }> = {
  "/dialer": { label: "In dialer", color: "#4a94ec" },
  "/crm/deal": { label: "Deal pages", color: "#6ab0f3" },
  "/lists": { label: "Sprint lists", color: "#3d7cc9" },
  "/hot-list": { label: "Hot list", color: "#2f64a3" },
  "/texts": { label: "Texting", color: "#8e6ae0" },
  "/inbox": { label: "Gorgias", color: "#7a5cc9" },
  "/crm": { label: "CRM list", color: "#b0a79a" },
  "/calendar": { label: "Calendar", color: "#a29782" },
};
const surfaceMeta = (surf: string) => SURFACES[surf] ?? { label: surf.replace(/^\//, "") || "other", color: "#9c9285" };

// Native tool windows (🧰 Tools) get their own named slices — never a
// generic "tools" lump (Kyle 9/9). Fixed colors; unknown tools cycle grey.
const TOOL_META: Record<string, { label: string; color: string }> = {
  gorgias: { label: "🎧 Gorgias", color: "#5a8bd6" },
  shopify: { label: "🛍 Shopify", color: "#7aa85a" },
  clickup: { label: "✅ ClickUp", color: "#a06bc9" },
  calendly: { label: "🗓 Calendly", color: "#4cb0a6" },
  browser: { label: "🌐 Browser", color: "#b0894c" },
  ops: { label: "🏔 Lone Peak Ops", color: "#c96b6b" },
};
const toolMeta = (tool: string, cfg?: { label: string; emoji: string }) =>
  cfg
    ? { label: `${cfg.emoji} ${cfg.label}`, color: TOOL_META[tool]?.color ?? "#8a8fa3" }
    : TOOL_META[tool] ?? { label: `🧰 ${tool.charAt(0).toUpperCase()}${tool.slice(1)}`, color: "#8a8fa3" };

function sec(n: number | null | undefined): string {
  if (n == null) return "—";
  return n >= 60 ? `${Math.floor(n / 60)}m ${Math.round(n % 60)}s` : `${Math.round(n)}s`;
}

function hm(s: number): string {
  const h = Math.floor(s / 3600);
  const m = Math.round((s % 3600) / 60);
  return h > 0 ? `${h}h ${m.toString().padStart(2, "0")}m` : `${m}m`;
}

function fmtClock(iso: string | null): string {
  if (!iso) return "—";
  return new Date(iso).toLocaleTimeString("en-US", {
    timeZone: "America/Los_Angeles", hour: "numeric", minute: "2-digit",
  });
}

function shiftDate(date: string, days: number): string {
  return new Date(new Date(`${date}T12:00:00Z`).getTime() + days * 86_400_000).toISOString().slice(0, 10);
}
function shiftMonth(date: string, n: number): string {
  const [y, m] = date.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 10);
}
/** Monday–Sunday containing the date (ISO strings). */
function weekBounds(date: string): { start: string; end: string } {
  const dt = new Date(`${date}T12:00:00Z`);
  const dow = (dt.getUTCDay() + 6) % 7;
  const mon = new Date(dt.getTime() - dow * 86_400_000);
  return { start: mon.toISOString().slice(0, 10), end: new Date(mon.getTime() + 6 * 86_400_000).toISOString().slice(0, 10) };
}
function monthBounds(date: string): { start: string; end: string } {
  const [y, m] = date.split("-").map(Number);
  const mm = String(m).padStart(2, "0");
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { start: `${y}-${mm}-01`, end: `${y}-${mm}-${String(last).padStart(2, "0")}` };
}
const fmtDay = (d: string, opts: Intl.DateTimeFormatOptions) => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", ...opts });

type Mode = "day" | "week" | "month" | "custom";

export function EngagementView() {
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  const [mode, setMode] = useState<Mode>("day");
  const [date, setDate] = useState<string>(today); // anchor day (day mode = the day; week/month = any day inside)
  const [customStart, setCustomStart] = useState(() => shiftDate(today, -13));
  const [customEnd, setCustomEnd] = useState(today);
  const [data, setData] = useState<{ kpiHours: number; start?: string; end?: string; days?: number; activeDays?: number;
  toolLabels?: Record<string, { label: string; emoji: string }>; reps: RepRow[]; trend: { date: string; byRep: Record<string, number> }[] } | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const isRange = mode !== "day";
  const range =
    mode === "week" ? weekBounds(date)
    : mode === "month" ? monthBounds(date)
    : mode === "custom" ? { start: customStart, end: customEnd }
    : null;
  const query = range ? `start=${range.start}&end=${range.end}` : `date=${date}`;

  const load = useCallback(async (qs: string) => {
    setLoading(true);
    setError(null);
    try {
      const r = await fetch(`/api/admin/engagement?${qs}`);
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      setData(await r.json());
    } catch (e) {
      setError(String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load(query);
  }, [query, load]);

  const kpiS = (data?.kpiHours ?? 4) * 3600;
  // Range goal = daily KPI × days the TEAM was active in the range (weekends
  // and holidays don't count against anyone).
  const goalS = isRange ? kpiS * Math.max(1, data?.activeDays ?? 1) : kpiS;
  const step = (n: number) => setDate(mode === "month" ? shiftMonth(date, n) : shiftDate(date, mode === "week" ? 7 * n : n));
  const headline =
    mode === "day" ? fmtDay(date, { weekday: "short", month: "short", day: "numeric" })
    : mode === "week" ? `Week of ${fmtDay(range!.start, { month: "short", day: "numeric" })}`
    : mode === "month" ? fmtDay(range!.start, { month: "long", year: "numeric" })
    : `${customStart} → ${customEnd}`;

  return (
    <div>
      <div className="viewhead">
        <h1>⏱ Engagement</h1>
      </div>
      <p className="viewsub">
        Primary KPI (12/8): <b>{(data as any)?.productivePct ?? 80}% of each rep's own observed day on sales work</b> — phone time, sales pages
        (dialer, deals, lists, texts, Gorgias…), Ops/tools and logged Away time. Phone time ≥ {data?.kpiHours ?? 4}h/day stays the most valuable
        piece inside it. Idle = uncovered gaps; non-sales pages (scoreboard, settings, analytics) count against.
      </p>
      <KpiControls productivePct={(data as any)?.productivePct ?? 80} repFocusEnabled={!!(data as any)?.repFocusEnabled} onSaved={() => void load(query)} />

      <div style={{ display: "flex", gap: 8, alignItems: "center", marginBottom: 18, flexWrap: "wrap" }}>
        <div style={{ display: "flex", gap: 4 }}>
          {(["day", "week", "month", "custom"] as Mode[]).map((m) => (
            <button key={m} className={`btn ${mode === m ? "primary" : "ghost"}`} style={{ padding: "4px 12px", fontSize: 13 }} onClick={() => setMode(m)}>
              {m === "day" ? "Day" : m === "week" ? "Week" : m === "month" ? "Month" : "Custom"}
            </button>
          ))}
        </div>
        {mode !== "custom" ? (
          <>
            <button className="btn ghost" onClick={() => step(-1)}>‹</button>
            <b style={{ fontSize: 15, minWidth: 150, textAlign: "center" }}>{headline}</b>
            <button className="btn ghost" onClick={() => step(1)} disabled={(range?.start ?? date) > today || (mode === "day" && date >= today)}>›</button>
            {date !== today && (
              <button className="btn ghost" style={{ fontSize: 13 }} onClick={() => setDate(today)}>{mode === "day" ? "Today" : mode === "week" ? "This week" : "This month"}</button>
            )}
          </>
        ) : (
          <>
            <input type="date" className="vmsel" value={customStart} max={customEnd} onChange={(e) => setCustomStart(e.target.value)} style={{ width: 150 }} />
            <span style={{ color: "var(--text-3)" }}>→</span>
            <input type="date" className="vmsel" value={customEnd} min={customStart} max={today} onChange={(e) => setCustomEnd(e.target.value)} style={{ width: 150 }} />
          </>
        )}
        {isRange && data?.days != null && (
          <span style={{ fontSize: 12.5, color: "var(--text-3)" }}>
            {data.days} days · {data.activeDays ?? 0} active · goal {hm(goalS)} ({data.kpiHours}h × active days)
          </span>
        )}
      </div>

      {error && <p className="viewsub" style={{ color: "var(--crit)" }}>{error}</p>}
      {loading && !data && <p className="viewsub">Loading…</p>}

      {data?.reps.map((r) => {
        // Non-call time splits by surface when the breakdown exists; the
        // legacy between/other buckets remain as the fallback.
        const surfEntries = Object.entries(r.surfaces ?? {}).sort((a, b) => b[1] - a[1]);
        const hasSurfaces = surfEntries.length > 0;
        const stack: { key: string; label: string; s: number; color: string }[] = [
          { key: "talking", label: "Talking (outbound)", s: r.talkingS - r.inboundTalkS, color: COLORS.talking },
          { key: "inbound", label: "Inbound calls", s: r.inboundTalkS, color: "#2bb8a1" },
          { key: "dialing", label: "Dialing", s: r.dialingS, color: COLORS.dialing },
          ...(hasSurfaces
            ? surfEntries.map(([surf, s]) => {
                const m = surfaceMeta(surf);
                return { key: `surf:${surf}`, label: m.label, s, color: m.color };
              })
            : [
                { key: "between", label: "Between calls", s: r.betweenS, color: COLORS.between },
                { key: "other", label: "Other work", s: r.otherS, color: COLORS.other },
              ]),
          ...Object.entries(r.tools ?? {})
            .sort((a, b) => b[1] - a[1])
            .map(([tool, s]) => {
              const m = toolMeta(tool, data?.toolLabels?.[tool]);
              return { key: `tool:${tool}`, label: m.label, s, color: m.color };
            }),
          ...Object.entries(r.away ?? {})
            .sort((a, b) => b[1] - a[1])
            .map(([reason, s]) => ({ key: `away:${reason}`, label: AWAY_META[reason]?.label ?? `Away (${reason})`, s, color: AWAY_META[reason]?.color ?? "#a8863a" })),
          { key: "idle", label: "Idle", s: r.idleS, color: COLORS.idle },
        ];
        const awayList = (r.awaySessions ?? []).filter((a) => a.s >= 60);
        const total = stack.reduce((a, x) => a + x.s, 0);
        const dialerActiveS = r.talkingS - r.inboundTalkS + r.dialingS + (r.surfaces?.["/dialer"] ?? 0);
        const pct = Math.min(r.engagedS / goalS, 1);
        const met = r.engagedS >= goalS;
        const target = ((data as any)?.productivePct ?? 80) / 100;
        const pp = r.productivePct ?? null;
        const ppMet = pp != null && pp >= target;
        const ppColor = pp == null ? "var(--text-3)" : pp >= target ? "var(--good)" : pp >= target - 0.15 ? "var(--warn)" : "var(--crit)";
        return (
          <div key={r.email || r.repId} className="card" style={{ marginBottom: 14, padding: "16px 18px" }}>
            <div style={{ display: "flex", alignItems: "baseline", gap: 12, flexWrap: "wrap", marginBottom: 10 }}>
              <b style={{ fontSize: 16 }}>{r.name}</b>
              <span style={{ fontSize: 22, fontWeight: 800, color: ppColor }} title={`${hm(r.productiveS ?? 0)} productive of ${hm(r.observedS ?? 0)} observed`}>
                {pp == null ? "—" : `${Math.round(pp * 100)}%`}
              </span>
              <span style={{ fontSize: 13, color: "var(--text-3)" }}>productive {ppMet ? "✓" : `(goal ${Math.round(target * 100)}%)`} · {hm(r.productiveS ?? 0)} of {hm(r.observedS ?? 0)}</span>
              <span style={{ fontSize: 16, fontWeight: 700, color: met ? "var(--good)" : "var(--text-1)", marginLeft: 8 }}>
                {hm(r.engagedS)}
              </span>
              <span style={{ fontSize: 13, color: "var(--text-3)" }}>
                on the phone {met ? "✓" : `of ${isRange ? hm(goalS) : `${data.kpiHours}h`}`}
                {isRange && (r as any).activeDays != null ? ` · ${hm(r.engagedS / Math.max(1, (r as any).activeDays))}/active day` : ""}
              </span>
              <span style={{ fontSize: 12.5, color: "var(--text-3)", marginLeft: "auto" }}>
                {r.dials} dials · {r.connects} connects ·{" "}
                {isRange ? `${(r as any).activeDays ?? 0} active days` : `${fmtClock(r.firstAt)}–${fmtClock(r.lastAt)}`}
              </span>
            </div>

            {/* KPI progress: productive share (primary) with the goal tick; phone-time sub-goal as a thin line under it */}
            <div style={{ height: 8, borderRadius: 4, background: "var(--surface-2)", marginBottom: 4, overflow: "hidden", position: "relative" }}>
              <div style={{ width: `${Math.min(100, (pp ?? 0) * 100)}%`, height: "100%", borderRadius: 4, background: ppColor }} />
              <div style={{ position: "absolute", left: `${target * 100}%`, top: 0, bottom: 0, width: 2, background: "var(--text-1)", opacity: 0.55 }} />
            </div>
            <div style={{ height: 3, borderRadius: 2, background: "var(--surface-2)", marginBottom: 12, overflow: "hidden" }} title={`Phone time ${hm(r.engagedS)} of ${hm(goalS)}`}>
              <div style={{ width: `${pct * 100}%`, height: "100%", borderRadius: 2, background: met ? "var(--good)" : "var(--accent)" }} />
            </div>

            {/* Day composition */}
            {total > 0 ? (
              <>
                <div style={{ display: "flex", height: 26, borderRadius: 7, overflow: "hidden", border: "1px solid var(--border-soft)" }}>
                  {stack.filter((x) => x.s > 0).map((x) => (
                    <div
                      key={x.key}
                      title={`${x.label}: ${hm(x.s)}`}
                      style={{ width: `${(x.s / total) * 100}%`, background: x.color, minWidth: x.s > 0 ? 2 : 0 }}
                    />
                  ))}
                </div>
                <div style={{ display: "flex", gap: 16, flexWrap: "wrap", marginTop: 8, fontSize: 12.5, color: "var(--text-2)" }}>
                  {stack.filter((x) => x.s > 0).map((x) => (
                    <span key={x.key}>
                      <span style={{ display: "inline-block", width: 10, height: 10, borderRadius: 3, background: x.color, marginRight: 5, verticalAlign: -1 }} />
                      {x.label} <b>{hm(x.s)}</b>
                    </span>
                  ))}
                </div>

                {/* Detail metrics: dialer efficiency + what they produced */}
                <div style={{ display: "flex", gap: 22, flexWrap: "wrap", marginTop: 12, paddingTop: 10, borderTop: "1px solid var(--border-soft)", fontSize: 12.5 }}>
                  <span title="Talk + dial + between-call time spent in the dialer, vs what it produced">
                    <span style={{ color: "var(--text-3)" }}>Dialer focus </span>
                    <b>{hm(dialerActiveS)}</b>
                    <span style={{ color: "var(--text-3)" }}> → {r.dials} dials · {hm(r.talkingS - r.inboundTalkS)} talk</span>
                  </span>
                  <span title="Average time from a lead appearing to pressing Dial (reviewing the deal + script)">
                    <span style={{ color: "var(--text-3)" }}>Avg review→dial </span>
                    <b>{sec(r.avgViewS)}</b>
                  </span>
                  <span title="Average time from call end to pressing Next (disposition + wrap-up)">
                    <span style={{ color: "var(--text-3)" }}>Avg wrap-up </span>
                    <b>{sec(r.avgWrapS)}</b>
                    {r.cycles ? <span style={{ color: "var(--text-3)" }}> · {r.cycles} cycles</span> : null}
                  </span>
                  {r.actions && (
                    <span title="Rep-authored records today">
                      <span style={{ color: "var(--text-3)" }}>Produced </span>
                      <b>{r.actions.emails}</b><span style={{ color: "var(--text-3)" }}> emails · </span>
                      <b>{r.actions.texts}</b><span style={{ color: "var(--text-3)" }}> texts · </span>
                      <b>{r.actions.notes}</b><span style={{ color: "var(--text-3)" }}> notes · </span>
                      <b>{r.actions.scheduled}</b><span style={{ color: "var(--text-3)" }}> scheduled</span>
                    </span>
                  )}
                  {(r.awayS ?? 0) > 0 && (
                    <span title="Time logged away from the desk (meeting / showroom / other). Shown separately — not idle, not part of the calling goal">
                      <span style={{ color: "var(--text-3)" }}>Away from desk </span>
                      <b>{hm(r.awayS ?? 0)}</b>
                      <span style={{ color: "var(--text-3)" }}> · working {hm(r.engagedS + (r.awayS ?? 0))} incl. away</span>
                    </span>
                  )}
                </div>
                {awayList.length > 0 && (
                  <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 8, fontSize: 12 }}>
                    {awayList.map((a, i) => (
                      <span key={i} className="tx-chip" title={`${fmtClock(a.startedAt)}–${a.endedAt ? fmtClock(a.endedAt) : "now"}`} style={{ padding: "2px 8px", color: "var(--text-2)" }}>
                        {AWAY_META[a.reason]?.label.split(" ")[0] ?? "⏱"} {a.reason === "other" && a.note ? a.note : AWAY_META[a.reason]?.label.replace(/^\S+\s/, "") ?? a.reason} · {hm(a.s)}{!a.endedAt ? " · running" : ""}
                      </span>
                    ))}
                  </div>
                )}
              </>
            ) : (
              <p className="viewsub" style={{ margin: 0 }}>No activity recorded.</p>
            )}

            {/* 7-day engaged trend */}
            {data.trend.length > 0 && (
              <div style={{ display: "flex", gap: 6, alignItems: "flex-end", marginTop: 14, height: 46 }}>
                {data.trend.map((t) => {
                  const s = t.byRep[r.email] ?? 0;
                  const h = Math.max(3, Math.min(40, (s / kpiS) * 40));
                  const wide = data.trend.length > 10;
                  return (
                    <div key={t.date} title={`${t.date}: ${hm(s)} engaged`} style={{ textAlign: "center" }}>
                      <div style={{ width: wide ? 12 : 26, height: h, borderRadius: 3, background: s >= kpiS ? "var(--good)" : "var(--accent-2)", opacity: !isRange && t.date !== date ? 0.55 : 1 }} />
                      <div style={{ fontSize: 10, color: "var(--text-3)", marginTop: 3 }}>
                        {wide ? fmtDay(t.date, { day: "numeric" }) : fmtDay(t.date, { weekday: "narrow" })}
                      </div>
                    </div>
                  );
                })}
                <span style={{ fontSize: 11.5, color: "var(--text-3)", marginLeft: 6 }}>{data.trend.length}-day engaged · bar = vs {data.kpiHours}h/day</span>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}


/** Admin knobs for the KPI: the productive-share target and whether reps can see their own Focus page / sidebar meter. */
function KpiControls({ productivePct, repFocusEnabled, onSaved }: { productivePct: number; repFocusEnabled: boolean; onSaved: () => void }) {
  const [pct, setPct] = useState(productivePct);
  const [on, setOn] = useState(repFocusEnabled);
  const [busy, setBusy] = useState(false);
  useEffect(() => { setPct(productivePct); setOn(repFocusEnabled); }, [productivePct, repFocusEnabled]);
  const save = async (patch: Record<string, unknown>) => {
    setBusy(true);
    await fetch("/api/admin/engagement", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ config: patch }) }).catch(() => {});
    setBusy(false); onSaved();
  };
  return (
    <div style={{ display: "flex", gap: 14, alignItems: "center", flexWrap: "wrap", fontSize: 13, margin: "-4px 0 14px", color: "var(--text-2)" }}>
      <label style={{ display: "flex", gap: 6, alignItems: "center" }}>
        Goal
        <input className="vmsel" type="number" min={50} max={100} step={5} value={pct} onChange={(e) => setPct(Number(e.target.value))} onBlur={() => pct !== productivePct && void save({ productive_pct: pct })} style={{ width: 70 }} disabled={busy} />
        % productive
      </label>
      <label style={{ display: "flex", gap: 6, alignItems: "center" }}>
        <input type="checkbox" checked={on} disabled={busy} onChange={(e) => { setOn(e.target.checked); void save({ rep_focus_enabled: e.target.checked }); }} />
        Reps can see their own <b>My Focus</b> page + sidebar meter {on ? "(ON)" : "(off — admin preview only)"}
      </label>
      <a href="/focus" className="btn ghost" style={{ padding: "4px 10px", fontSize: 12.5 }}>Preview My Focus →</a>
      <button className="btn ghost" style={{ padding: "4px 10px", fontSize: 12.5 }} onClick={() => window.dispatchEvent(new Event("focus-nudge-preview"))} title="Show what the idle nudge looks like in the sidebar">Preview nudge</button>
    </div>
  );
}
