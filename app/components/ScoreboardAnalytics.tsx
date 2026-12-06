"use client";

import { useEffect, useState } from "react";
import { buildSlices, type EngSliceSource } from "./engagementMeta";

/**
 * Scoreboard analytics: dials↔talk scatter (one dot per rep-day), weekly SMS
 * response-rate lines, and lifetime talk-time leaders. Same fixed rep colors
 * and hover-tooltip pattern as the main scoreboard charts.
 */

interface DialsTalkRow { day: string; rep: string; dials: number; talk_s: number }
interface SmsRateRow { week: string; rep: string; outbound: number; replied: number }
interface SmsReplyRow { week: string; rep: string; replies: number; median_min: number | null; p75_min: number | null; within_15m: number }
interface LeaderRow { rep: string; peer_phone: string; contact_name: string | null; calls: number; talk_s: number; last_call: string }
interface JourneyTalkRow { rep: string; state: string; depositAt: string | null; confirmedAt: string | null; toDepositS: number; toConfirmS: number }

const SERIES_COLORS: Record<string, string> = {
  parker: "var(--series-parker)",
  jackson: "var(--series-jackson)",
  jesse: "var(--series-jesse)",
  colton: "var(--series-colton)",
  logan: "var(--series-logan)",
};
const FALLBACK_COLORS = ["#0ca30c", "#fab219", "#8a8a8a"];

const repKey = (name: string) => name.split(" ")[0].toLowerCase();

function fmtTalk(s: number): string {
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return h > 0 ? `${h}h ${m}m` : `${m}m ${s % 60}s`;
}

function fmtDay(iso: string): string {
  return new Date(`${iso}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

function pearson(pts: { x: number; y: number }[]): number | null {
  if (pts.length < 3) return null;
  const n = pts.length;
  const mx = pts.reduce((a, p) => a + p.x, 0) / n;
  const my = pts.reduce((a, p) => a + p.y, 0) / n;
  let num = 0, dx = 0, dy = 0;
  for (const p of pts) {
    num += (p.x - mx) * (p.y - my);
    dx += (p.x - mx) ** 2;
    dy += (p.y - my) ** 2;
  }
  return dx && dy ? num / Math.sqrt(dx * dy) : null;
}

type Tip = { x: number; y: number; html: string } | null;

/** Monday-of-week (PT) for weekly bucketing. */
function weekOf(iso: string): string {
  const dateStr = new Date(iso).toLocaleDateString("en-CA", { timeZone: "America/Los_Angeles" });
  const d = new Date(`${dateStr}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return d.toISOString().slice(0, 10);
}

interface TrendPoint { week: string; rep: string; avgS: number; n: number }

/** Weekly-average line chart: one line per rep, minutes on the y axis. */
function TrendChart({
  points,
  repsOrder,
  colorFor,
  onHover,
  label,
}: {
  points: TrendPoint[];
  repsOrder: string[];
  colorFor: (rep: string, i: number) => string;
  onHover: (tip: Tip) => void;
  label: string;
}) {
  const H = 250, W = 480, padL = 44, padB = 32, padT = 10, padR = 12;
  const plotW = W - padL - padR, plotH = H - padB - padT;
  const weeks = [...new Set(points.map((p) => p.week))].sort();
  const yMax = Math.max(10, Math.ceil(Math.max(...points.map((p) => p.avgS / 60), 0) / 10) * 10);
  const wx = (i: number) => padL + (weeks.length < 2 ? plotW / 2 : (i / (weeks.length - 1)) * plotW);
  const y = (s: number) => padT + plotH - (s / 60 / yMax) * plotH;

  if (points.length === 0) {
    return <div style={{ fontSize: 14, color: "var(--text-3)", padding: "24px 0" }}>No data yet.</div>;
  }
  return (
    <svg width="100%" height={H} viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="xMidYMid meet">
      {[0, 1, 2].map((g) => {
        const gy = padT + plotH - (plotH * g) / 2;
        return (
          <g key={g}>
            <line x1={padL} x2={W - padR} y1={gy} y2={gy} stroke={g === 0 ? "var(--chart-grid)" : "var(--chart-grid-soft)"} strokeWidth={1} />
            <text x={padL - 8} y={gy + 4} textAnchor="end" fontSize={10.5} fill="var(--chart-axis)">
              {Math.round((yMax * g) / 2)}m
            </text>
          </g>
        );
      })}
      {weeks.map((w, i) => (
        <text key={w} x={wx(i)} y={H - 8} textAnchor="middle" fontSize={10.5} fill="var(--chart-axis)">
          {fmtDay(w)}
        </text>
      ))}
      {repsOrder.map((rep, ri) => {
        const pts = weeks
          .map((w, i) => ({ i, p: points.find((x) => x.week === w && x.rep === rep) }))
          .filter((x): x is { i: number; p: TrendPoint } => Boolean(x.p));
        const path = pts.map((x, j) => `${j === 0 ? "M" : "L"}${wx(x.i)},${y(x.p.avgS)}`).join(" ");
        return (
          <g key={rep}>
            {pts.length > 1 && <path d={path} fill="none" stroke={colorFor(rep, ri)} strokeWidth={2} />}
            {pts.map((x) => (
              <circle
                key={x.i}
                cx={wx(x.i)}
                cy={y(x.p.avgS)}
                r={4.5}
                fill={colorFor(rep, ri)}
                stroke="var(--surface-1)"
                strokeWidth={2}
                onMouseMove={(e) =>
                  onHover({
                    x: e.clientX,
                    y: e.clientY,
                    html: `${rep.split(" ")[0]} · wk of ${fmtDay(x.p.week)}<br><b>${fmtTalk(Math.round(x.p.avgS))}</b> avg ${label} · ${x.p.n} ${x.p.n === 1 ? "journey" : "journeys"}`,
                  })
                }
                onMouseLeave={() => onHover(null)}
              />
            ))}
          </g>
        );
      })}
    </svg>
  );
}

/** (rep, week) → average of a per-journey talk metric. */
function weeklyAverages(
  rows: JourneyTalkRow[],
  dateOf: (r: JourneyTalkRow) => string | null,
  valueOf: (r: JourneyTalkRow) => number
): TrendPoint[] {
  const acc = new Map<string, { rep: string; week: string; sum: number; n: number }>();
  for (const r of rows) {
    const date = dateOf(r);
    const v = valueOf(r);
    if (!date || v <= 0) continue;
    const week = weekOf(date);
    const key = `${r.rep}|${week}`;
    const a = acc.get(key) ?? { rep: r.rep, week, sum: 0, n: 0 };
    a.sum += v;
    a.n++;
    acc.set(key, a);
  }
  return [...acc.values()].map((a) => ({ week: a.week, rep: a.rep, avgS: a.sum / a.n, n: a.n }));
}

export function ScoreboardAnalytics({ onHover }: { onHover: (tip: Tip) => void }) {
  const [data, setData] = useState<{ reps?: string[]; dialsTalk: DialsTalkRow[]; smsRate: SmsRateRow[]; smsReply?: SmsReplyRow[]; leaders: LeaderRow[]; journeyTalk: JourneyTalkRow[] } | null>(null);
  const [eng, setEng] = useState<{
    dates: string[];
    toolLabels: Record<string, { label: string; emoji: string }>;
    reps: (EngSliceSource & { name: string; engagedS: number })[];
  } | null>(null);
  // Timeframe: defaults to YESTERDAY (a complete day) — "today" builds live.
  const [engTf, setEngTf] = useState<{ kind: "yesterday" | "today" | "week" | "date"; date?: string }>({ kind: "yesterday" });
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    fetch("/api/scoreboard/analytics")
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
      .then(setData)
      .catch((e) => setError(String(e)));
  }, []);

  useEffect(() => {
    const localYmd = (daysAgo: number) => {
      const d = new Date(Date.now() - daysAgo * 86_400_000);
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    };
    const qs =
      engTf.kind === "week"
        ? "?range=week"
        : engTf.kind === "today"
          ? `?date=${localYmd(0)}`
          : engTf.kind === "date" && engTf.date
            ? `?date=${engTf.date}`
            : ""; // default = yesterday, server-side
    setEng(null);
    fetch(`/api/scoreboard/engagement${qs}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => d && setEng(d))
      .catch(() => {});
  }, [engTf]);

  if (error) return <div className="viewsub">Couldn’t load analytics: {error}</div>;
  if (!data) return <div className="viewsub">Loading analytics…</div>;

  // Current sales reps only (server-decided): deleted users and admins never appear.
  const allowed = new Set(data.reps ?? []);
  const reps = (data.reps?.length ? data.reps : [...new Set(data.dialsTalk.map((r) => r.rep))]).filter((r) => !data.reps?.length || allowed.has(r));
  const colorFor = (rep: string, i: number) => SERIES_COLORS[repKey(rep)] ?? FALLBACK_COLORS[i % FALLBACK_COLORS.length];

  // ── Scatter: dials vs talk minutes, one point per rep-day ────────────────
  const H = 250, W = 480, padL = 44, padB = 32, padT = 10, padR = 12;
  const plotW = W - padL - padR, plotH = H - padB - padT;
  const points = data.dialsTalk
    .filter((r) => r.dials > 0 || r.talk_s > 0)
    .map((r) => ({ ...r, x: r.dials, y: r.talk_s / 60 }));
  const xMax = Math.max(10, Math.ceil(Math.max(...points.map((p) => p.x), 0) / 10) * 10);
  const yMax = Math.max(10, Math.ceil(Math.max(...points.map((p) => p.y), 0) / 10) * 10);
  const sx = (v: number) => padL + (v / xMax) * plotW;
  const sy = (v: number) => padT + plotH - (v / yMax) * plotH;
  const rByRep = reps
    .map((rep) => {
      const r = pearson(points.filter((p) => p.rep === rep).map((p) => ({ x: p.x, y: p.y })));
      return r == null ? null : `${rep.split(" ")[0]} r = ${r.toFixed(2)}`;
    })
    .filter(Boolean)
    .join(" · ");

  // ── SMS response rate: weekly % per rep ──────────────────────────────────
  // Readable version (Kyle 12/4): one row per rep — 30-day rate with the
  // counts behind it, and the last 8 weeks as small bars — instead of
  // crossing lines. Team row = everyone, including unassigned lines.
  const weeks = [...new Set(data.smsRate.map((r) => r.week))].sort().slice(-8);
  const smsReps = reps.filter((rep) => data.smsRate.some((r) => r.rep === rep));
  const cutoff30 = new Date(Date.now() - 30 * 86_400_000).toISOString().slice(0, 10);
  const smsTotals = (rep: string | null) => {
    const rows = data.smsRate.filter((r) => (rep ? r.rep === rep : true) && r.week >= cutoff30);
    const out = rows.reduce((a, r) => a + r.outbound, 0), rp = rows.reduce((a, r) => a + r.replied, 0);
    return { out, replied: rp, pct: out ? Math.round((100 * rp) / out) : null };
  };
  // Reply speed (Phase 2, 12/5): minutes from a customer's text to our first
  // reply, last 30 days. Weekly medians are pooled by weighting on reply count.
  const replyStats = (rep: string | null) => {
    const rows = (data.smsReply ?? []).filter((r) => (rep ? r.rep === rep : true) && r.week >= cutoff30 && r.median_min != null);
    const n = rows.reduce((a, r) => a + r.replies, 0);
    if (!n) return null;
    const median = rows.reduce((a, r) => a + (r.median_min ?? 0) * r.replies, 0) / n;
    const fast = rows.reduce((a, r) => a + r.within_15m, 0);
    return { n, median, fastPct: Math.round((100 * fast) / n) };
  };
  const fmtMin = (m: number) => (m < 60 ? `${Math.round(m)}m` : m < 1440 ? `${(m / 60).toFixed(1)}h` : `${(m / 1440).toFixed(1)}d`);
  const smsWeekly = (rep: string | null) => weeks.map((w) => {
    const rows = data.smsRate.filter((r) => r.week === w && (rep ? r.rep === rep : true));
    const out = rows.reduce((a, r) => a + r.outbound, 0), rp = rows.reduce((a, r) => a + r.replied, 0);
    return { week: w, out, replied: rp, pct: out ? Math.round((100 * rp) / out) : null };
  });

  const leadersByRep = new Map<string, LeaderRow[]>();
  for (const l of data.leaders) {
    leadersByRep.set(l.rep, [...(leadersByRep.get(l.rep) ?? []), l]);
  }

  // Talk investment per sale: per-rep lifetime averages + weekly trends.
  const jt = data.journeyTalk ?? [];
  const talkReps = [...new Set(jt.map((r) => r.rep))].filter((r) => !data.reps?.length || allowed.has(r)).sort((a, b) => {
    const ia = reps.indexOf(a), ib = reps.indexOf(b);
    return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib) || a.localeCompare(b);
  });
  const repAvg = (rep: string, pick: (r: JourneyTalkRow) => number) => {
    const vals = jt.filter((r) => r.rep === rep).map(pick).filter((v) => v > 0);
    return vals.length ? { avgS: vals.reduce((a, b) => a + b, 0) / vals.length, n: vals.length } : null;
  };

  return (
    <>
      <div className="charts" style={{ marginTop: 18 }}>
        <div className="card chart-card">
          <h3>Dials vs talk time</h3>
          <div className="sub">
            Each dot is one rep-day (last 60 days){rByRep ? ` · ${rByRep}` : ""}
          </div>
          <div className="legend">
            {reps.map((rep, i) => (
              <span key={rep}>
                <span className="sw" style={{ background: colorFor(rep, i) }} />
                {rep.split(" ")[0]}
              </span>
            ))}
          </div>
          <svg width="100%" height={H} viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="xMidYMid meet">
            {[0, 1, 2].map((g) => {
              const y = padT + plotH - (plotH * g) / 2;
              return (
                <g key={g}>
                  <line x1={padL} x2={W - padR} y1={y} y2={y} stroke={g === 0 ? "var(--chart-grid)" : "var(--chart-grid-soft)"} strokeWidth={1} />
                  <text x={padL - 8} y={y + 4} textAnchor="end" fontSize={10.5} fill="var(--chart-axis)">
                    {Math.round((yMax * g) / 2)}m
                  </text>
                </g>
              );
            })}
            {[0, 1, 2].map((g) => {
              const x = padL + (plotW * g) / 2;
              return (
                <text key={g} x={x} y={H - 8} textAnchor="middle" fontSize={10.5} fill="var(--chart-axis)">
                  {Math.round((xMax * g) / 2)} dials
                </text>
              );
            })}
            {points.map((p, i) => (
              <circle
                key={i}
                cx={sx(p.x)}
                cy={sy(p.y)}
                r={4.5}
                fill={colorFor(p.rep, reps.indexOf(p.rep))}
                stroke="var(--surface-1)"
                strokeWidth={2}
                onMouseMove={(e) =>
                  onHover({
                    x: e.clientX,
                    y: e.clientY,
                    html: `${p.rep.split(" ")[0]} · ${fmtDay(p.day)}<br><b>${p.dials}</b> dials · <b>${fmtTalk(p.talk_s)}</b> talk`,
                  })
                }
                onMouseLeave={() => onHover(null)}
              />
            ))}
          </svg>
        </div>

        <div className="card chart-card">
          <h3>Text response rate</h3>
          <div className="sub">Share of outbound texts that got a reply within 48 hours · last 30 days, with the last {weeks.length} weeks as bars. <b>Reply</b> = median time from a customer's text (8am–8pm MT) to our first reply; <b>≤15m</b> = share answered within 15 minutes.</div>
          {data.smsRate.length === 0 ? (
            <div style={{ fontSize: 14, color: "var(--text-3)", padding: "24px 0" }}>No texts in the window yet.</div>
          ) : (
            <table style={{ width: "100%", borderCollapse: "collapse", marginTop: 6 }}>
              <thead>
                <tr>
                  {["Rep", "Sent", "Replied", "Rate", "Reply", "≤15m", `Weekly (${weeks.length} wks)`].map((h, i) => (
                    <th key={h} style={{ textAlign: i === 0 || i === 6 ? "left" : "right", fontSize: 11.5, color: "var(--text-3)", fontWeight: 600, padding: "4px 6px", borderBottom: "1px solid var(--border-soft)" }}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {[...smsReps.map((r) => ({ rep: r as string | null, label: r.split(" ")[0], color: colorFor(r, reps.indexOf(r)) })), { rep: null as string | null, label: "Team", color: "var(--text-3)" }].map(({ rep, label, color }) => {
                  const t = smsTotals(rep);
                  const wk = smsWeekly(rep);
                  const rs = replyStats(rep);
                  const td: React.CSSProperties = { padding: "6px 6px", borderBottom: "1px solid var(--border-soft)", fontSize: 13.5, fontVariantNumeric: "tabular-nums", textAlign: "right", whiteSpace: "nowrap" };
                  return (
                    <tr key={label} style={rep ? undefined : { color: "var(--text-2)" }}>
                      <td style={{ ...td, textAlign: "left" }}><span className="sw" style={{ background: color, marginRight: 6 }} />{rep ? <b>{label}</b> : <i>Team</i>}</td>
                      <td style={td}>{t.out}</td>
                      <td style={td}>{t.replied}</td>
                      <td style={{ ...td, fontWeight: 800, fontSize: 16, color: t.pct == null ? "var(--text-3)" : t.pct >= 50 ? "var(--good)" : t.pct < 30 ? "var(--crit)" : undefined }}>{t.pct == null ? "—" : `${t.pct}%`}</td>
                      <td style={{ ...td, fontWeight: 700, color: !rs ? "var(--text-3)" : rs.median <= 15 ? "var(--good)" : rs.median > 120 ? "var(--crit)" : undefined }} title={rs ? `${rs.n} replies in 30 days` : "No customer texts answered in the window"}>{rs ? fmtMin(rs.median) : "—"}</td>
                      <td style={td}>{rs ? `${rs.fastPct}%` : "—"}</td>
                      <td style={{ ...td, textAlign: "left" }}>
                        <div style={{ display: "flex", gap: 3, alignItems: "flex-end", height: 28 }}>
                          {wk.map((w) => (
                            <div
                              key={w.week}
                              onMouseMove={(e) => onHover({ x: e.clientX, y: e.clientY, html: `${label} · wk of ${fmtDay(w.week)}<br><b>${w.replied}/${w.out}</b> replied${w.pct == null ? "" : ` · <b>${w.pct}%</b>`}` })}
                              onMouseLeave={() => onHover(null)}
                              style={{ width: 14, height: Math.max(2, Math.round(((w.pct ?? 0) / 100) * 28)), background: w.out ? color : "var(--border-soft)", borderRadius: 2, opacity: w.out ? 0.9 : 0.5 }}
                            />
                          ))}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      </div>

      <div className="card" style={{ marginTop: 18 }}>
        <h3 style={{ margin: 0 }}>Talk time per sale</h3>
        <div className="sub" style={{ marginBottom: 12 }}>
          Conversation minutes invested per journey — before the $500 deposit, and from deposit to the confirmed build
        </div>
        {jt.length === 0 ? (
          <div style={{ fontSize: 14, color: "var(--text-3)" }}>No journeys with matched calls yet.</div>
        ) : (
          <div style={{ display: "flex", gap: 12, flexWrap: "wrap", marginBottom: 6 }}>
            {talkReps.map((rep, i) => {
              const dep = repAvg(rep, (r) => r.toDepositS);
              const conf = repAvg(rep, (r) => (r.confirmedAt ? r.toConfirmS : 0));
              return (
                <div key={rep} style={{ background: "var(--surface-2)", borderRadius: 9, padding: "10px 14px", minWidth: 220, flex: 1 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 7, marginBottom: 6 }}>
                    <span className="sw" style={{ background: colorFor(rep, reps.indexOf(rep) === -1 ? i : reps.indexOf(rep)) }} />
                    <b style={{ fontSize: 14 }}>{rep.split(" ")[0]}</b>
                  </div>
                  <div style={{ display: "flex", gap: 18 }}>
                    <div>
                      <div style={{ fontSize: 19, fontWeight: 800 }}>{dep ? fmtTalk(Math.round(dep.avgS)) : "—"}</div>
                      <div style={{ fontSize: 12, color: "var(--text-3)" }}>avg → deposit{dep ? ` (${dep.n})` : ""}</div>
                    </div>
                    <div>
                      <div style={{ fontSize: 19, fontWeight: 800 }}>{conf ? fmtTalk(Math.round(conf.avgS)) : "—"}</div>
                      <div style={{ fontSize: 12, color: "var(--text-3)" }}>avg → confirmation{conf ? ` (${conf.n})` : ""}</div>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      <div className="card" style={{ marginTop: 18 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          <h3 style={{ margin: 0 }}>Where the day went</h3>
          <span style={{ display: "inline-flex", gap: 6, marginLeft: "auto", alignItems: "center" }}>
            {([["yesterday", "Yesterday"], ["today", "Today"], ["week", "This week"]] as const).map(([k, label]) => (
              <button
                key={k}
                className={`btn ${engTf.kind === k ? "primary" : "ghost"}`}
                style={{ padding: "4px 12px", fontSize: 12.5 }}
                onClick={() => setEngTf({ kind: k })}
              >
                {label}
              </button>
            ))}
            <input
              type="date"
              className="vmsel"
              style={{ width: "auto", fontSize: 12.5, padding: "4px 8px" }}
              value={engTf.kind === "date" ? engTf.date ?? "" : ""}
              onChange={(e) => e.target.value && setEngTf({ kind: "date", date: e.target.value })}
              title="Pick any past day"
            />
          </span>
        </div>
        <div className="sub" style={{ marginBottom: 12 }}>
          Engagement mix per rep{eng ? ` · ${eng.dates.length > 1 ? `${eng.dates[0]} → ${eng.dates[eng.dates.length - 1]}` : eng.dates[0]}` : ""} —
          calls, app surfaces, tools, idle. Same data as the admin engagement page, so everyone can see what the top
          of the leaderboard spends time on.
        </div>
        {!eng ? (
          <div style={{ fontSize: 14, color: "var(--text-3)" }}>Loading…</div>
        ) : eng.reps.length === 0 ? (
          <div style={{ fontSize: 14, color: "var(--text-3)" }}>No activity tracked in this timeframe.</div>
        ) : (
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(230px, 1fr))", gap: 16 }}>
            {eng.reps.map((r) => (
              <RepDayPie key={r.name} rep={r} toolLabels={eng.toolLabels} />
            ))}
          </div>
        )}
      </div>
    </>
  );
}


function fmtHM(sec: number): string {
  const h = Math.floor(sec / 3600);
  const m = Math.round((sec % 3600) / 60);
  return h > 0 ? `${h}h ${m}m` : `${m}m`;
}

/** One rep's day as a donut: slice construction identical to the admin
 * engagement bar (shared engagementMeta), top 5 slices + Other (idle always
 * kept distinct so it can't hide). */
function RepDayPie({
  rep,
  toolLabels,
}: {
  rep: EngSliceSource & { name: string; engagedS: number };
  toolLabels: Record<string, { label: string; emoji: string }>;
}) {
  const raw = buildSlices(rep, toolLabels);
  const idle = raw.filter((x) => x.label === "Idle");
  const work = raw.filter((x) => x.label !== "Idle").sort((a, b) => b.s - a.s);
  const top = work.slice(0, 5);
  const restS = work.slice(5).reduce((a, x) => a + x.s, 0);
  const slices = [...top, ...(restS > 0 ? [{ label: "Other", s: restS, color: "#9c9285" }] : []), ...idle];
  const total = slices.reduce((a, x) => a + x.s, 0);
  if (total === 0) {
    return (
      <div style={{ textAlign: "center", color: "var(--text-3)", fontSize: 13 }}>
        <b style={{ color: "var(--text-2)" }}>{rep.name.split(" ")[0]}</b>
        <div>no activity yet</div>
      </div>
    );
  }
  const R = 62;
  const INNER = 34;
  const CX = 70;
  const CY = 70;
  let angle = -Math.PI / 2;
  const arcs = slices.map((sl) => {
    const frac = sl.s / total;
    const a0 = angle;
    const a1 = angle + frac * 2 * Math.PI;
    angle = a1;
    const large = a1 - a0 > Math.PI ? 1 : 0;
    const p = (a: number, r: number) => `${(CX + r * Math.cos(a)).toFixed(2)},${(CY + r * Math.sin(a)).toFixed(2)}`;
    // Donut segment: outer arc → line inward → inner arc back.
    const d = `M${p(a0, R)} A${R},${R} 0 ${large} 1 ${p(a1, R)} L${p(a1, INNER)} A${INNER},${INNER} 0 ${large} 0 ${p(a0, INNER)} Z`;
    return { ...sl, d, frac };
  });
  return (
    <div style={{ display: "flex", flexDirection: "column", alignItems: "center" }}>
      <svg viewBox="0 0 140 140" style={{ width: 140, height: 140 }}>
        {arcs.map((a, i) => (
          <path key={i} d={a.d} fill={a.color} stroke="var(--surface-1, #0f1115)" strokeWidth={1.5}>
            <title>{`${a.label}: ${fmtHM(a.s)} (${Math.round(a.frac * 100)}%)`}</title>
          </path>
        ))}
        <text x={CX} y={CY - 3} textAnchor="middle" fontSize="13" fontWeight="800" fill="var(--text-1, #e7e9ec)">
          {fmtHM(rep.engagedS)}
        </text>
        <text x={CX} y={CY + 12} textAnchor="middle" fontSize="9" fill="var(--text-3, #9aa0a6)">
          engaged
        </text>
      </svg>
      <b style={{ fontSize: 14, marginTop: 4 }}>{rep.name.split(" ")[0]}</b>
      <div style={{ fontSize: 11.5, color: "var(--text-2)", marginTop: 4, display: "grid", gap: 2 }}>
        {slices.slice(0, 4).map((sl, i) => (
          <span key={i} style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
            <span style={{ width: 8, height: 8, borderRadius: 2, background: sl.color, display: "inline-block", flexShrink: 0 }} />
            {sl.label} · {fmtHM(sl.s)}
          </span>
        ))}
      </div>
    </div>
  );
}
