"use client";

import { useEffect, useState } from "react";
import { GroupedBarChart, type Series } from "./GroupedBarChart";
import { ScoreboardAnalytics } from "./ScoreboardAnalytics";
import { LeadHandlingSection } from "./LeadHandlingSection";
import { useRoster } from "./useRoster";

// Fixed categorical assignment (never cycled): Parker rust, Jackson blue —
// the CVD-validated pair from the prototype. Extra reps get the fallbacks.
const SERIES_COLORS: Record<string, string> = {
  parker: "var(--series-parker)",
  jackson: "var(--series-jackson)",
  jesse: "var(--series-jesse)",
  colton: "var(--series-colton)",
  logan: "var(--series-logan)",
};
const FALLBACK_COLORS = ["#0ca30c", "#fab219"];

interface ScoreboardData {
  reps: { key: string; name: string; initials: string }[];
  days: string[];
  ranges: Record<
    string,
    {
      sub: string;
      dials: Record<string, number[]>;
      conv: Record<string, number[]>;
      tiles: Record<
        string,
        {
          dials: number;
          conv: number;
          convIn: number;
          vm: number;
          texts: number;
          textsIn: number;
          talk: string;
          avgTalk: string;
          rate: string;
          confs: number;
          confCalls?: number;
          deps?: number;
          confTalk: string;
          comm: string;
        }
      >;
    }
  >;
}

const RANGE_LABELS: [string, string][] = [
  ["day", "Today"],
  ["week", "This week"],
  ["lastweek", "Last week"],
  ["month", "Month"],
];

// Connect rate = conv ÷ dials — both shown, same numerator, no surprises.
// Inbound answered calls are annotated on the Conversations tile, not mixed in.
const TILE_LABELS: [keyof ScoreboardData["ranges"][string]["tiles"][string], string][] = [
  ["dials", "Dials"],
  ["conv", "Conversations"],
  ["vm", "VMs left"],
  ["texts", "Texts sent"],
  ["textsIn", "Texts received"],
  ["talk", "Talk time"],
  ["avgTalk", "Avg talk/conv"],
  ["rate", "Connect rate"],
  ["confs", "Confirmed deals"],
  ["deps", "Deposits MTD"],
];

export function ScoreboardView({ me }: { me?: { role: string; pipedriveUserId: number | null } | null }) {
  const [data, setData] = useState<ScoreboardData | null>(null);
  const roster = useRoster();
  const isAdmin = me?.role === "admin";
  const [error, setError] = useState<string | null>(null);
  const [range, setRange] = useState("week");
  const [tip, setTip] = useState<{ x: number; y: number; html: string } | null>(null);
  const [showCustom, setShowCustom] = useState(false);
  const [customStart, setCustomStart] = useState("");
  const [customEnd, setCustomEnd] = useState("");
  const [customData, setCustomData] = useState<ScoreboardData | null>(null);
  const [customLoading, setCustomLoading] = useState(false);

  const applyCustom = async () => {
    if (!customStart || !customEnd || customStart > customEnd) return;
    setCustomLoading(true);
    try {
      const r = await fetch(`/api/scoreboard?start=${customStart}&end=${customEnd}`);
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      setCustomData(await r.json());
      setRange("custom");
    } catch (e) {
      setError(String(e));
    } finally {
      setCustomLoading(false);
    }
  };

  useEffect(() => {
    const load = () =>
      fetch("/api/scoreboard")
        .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
        .then(setData)
        .catch((e) => setError(String(e)));
    load();
    const interval = setInterval(load, 60_000);
    return () => clearInterval(interval);
  }, []);

  if (error) return <div className="viewsub">Couldn’t load scoreboard: {error}</div>;
  if (!data) return <div className="viewsub">Loading…</div>;

  const D = range === "custom" && customData ? customData.ranges.custom : data.ranges[range];
  if (!D) return <div className="viewsub">Loading…</div>;
  const colorFor = (key: string, i: number) =>
    SERIES_COLORS[key] ?? FALLBACK_COLORS[i % FALLBACK_COLORS.length];
  const mkSeries = (metric: Record<string, number[]>): Series[] =>
    data.reps.map((r, i) => ({
      key: r.key,
      label: r.name.split(" ")[0],
      color: colorFor(r.key, i),
      values: metric[r.key] ?? [],
    }));

  const legend = (
    <div className="legend">
      {data.reps.map((r, i) => (
        <span key={r.key}>
          <span className="sw" style={{ background: colorFor(r.key, i) }} />
          {r.name.split(" ")[0]}
        </span>
      ))}
    </div>
  );

  return (
    <>
      <h2 className="viewtitle">Team scoreboard</h2>
      <div className="viewsub">Calls and texts from the phone system · confirmations and commission from sales journeys</div>
      <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
        <div className="range-toggle" style={{ marginBottom: 0 }}>
          {RANGE_LABELS.map(([key, label]) => (
            <button key={key} className={range === key ? "active" : ""} onClick={() => setRange(key)}>
              {label}
            </button>
          ))}
          <button
            className={range === "custom" ? "active" : ""}
            onClick={() => setShowCustom((v) => !v)}
          >
            Custom{range === "custom" && customData ? ` ✓` : "…"}
          </button>
        </div>
        {showCustom && (
          <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
            <input
              type="date"
              className="vmsel"
              style={{ width: "auto" }}
              value={customStart}
              onChange={(e) => setCustomStart(e.target.value)}
            />
            <span style={{ color: "var(--text-3)" }}>–</span>
            <input
              type="date"
              className="vmsel"
              style={{ width: "auto" }}
              value={customEnd}
              onChange={(e) => setCustomEnd(e.target.value)}
            />
            <button
              className="btn primary"
              style={{ padding: "8px 14px", fontSize: 14 }}
              onClick={applyCustom}
              disabled={customLoading || !customStart || !customEnd}
            >
              {customLoading ? "…" : "Apply"}
            </button>
          </div>
        )}
      </div>
      <div style={{ height: 20 }} />

      {data.reps.map((r, i) => {
        const t = D.tiles[r.key];
        return (
          // .repblock = one rep's row; the v2 skin frames it and lays the 10
          // tiles out as an equal 5×2 grid under the name (default UI unchanged).
          <div className="repline repblock" key={r.key} style={{ ["--rep-color" as string]: colorFor(r.key, i) }}>
            <div className="who">
              <div className="avatar" style={{ background: colorFor(r.key, i) }}>
                {r.initials}
              </div>
              {r.name}
            </div>
            {TILE_LABELS.map(([field, label]) => (
              <div
                className="stat-tile"
                key={label}
                // Hover: a soft glow follows the pointer (CSS reads --mx/--my; nothing moves or resizes).
                onMouseMove={(e) => { const b = e.currentTarget.getBoundingClientRect(); e.currentTarget.style.setProperty("--mx", `${e.clientX - b.left}px`); e.currentTarget.style.setProperty("--my", `${e.clientY - b.top}px`); }}
              >
                <div className="n">{t?.[field] ?? "—"}</div>
                <div className="l">{label}</div>
                {field === "conv" && (t?.convIn ?? 0) > 0 && (
                  <div className="d">
                    +{t.convIn} inbound · {t.conv + t.convIn} total
                  </div>
                )}
                {field === "confs" && (t?.confCalls ?? 0) > 0 && (
                  <div className="d">{t.confCalls} confirmation call{t.confCalls === 1 ? "" : "s"} · {t.confTalk}</div>
                )}
              </div>
            ))}
          </div>
        );
      })}

      {/* Lead handling (Kyle 12/4): each rep sees only their own; admins can pick. */}
      {(isAdmin || me?.pipedriveUserId != null) && (
        <LeadHandlingSection
          title={isAdmin ? "Lead handling by source" : "Your lead handling by source"}
          intro={isAdmin ? "Leads created in the range (open, won and lost): attempted, contacted, or never touched, per source." : "Leads assigned to you that were created in the range: which ones you attempted, which you reached, and which are still untouched, per source."}
          status="all"
          roster={isAdmin ? roster.active : undefined}
          excludeHotlist={false}
          apiPath="/api/scoreboard/handling"
        />
      )}

      <div className="charts">
        <div className="card chart-card">
          <h3>Dials by day</h3>
          <div className="sub">{D.sub}</div>
          {legend}
          <GroupedBarChart days={data.days} series={mkSeries(D.dials)} vbW={620} unit="dials" onHover={setTip} />
        </div>
        <div className="card chart-card">
          <h3>Conversations by day</h3>
          <div className="sub">Live two-way calls (voicemails excluded)</div>
          {legend}
          <GroupedBarChart days={data.days} series={mkSeries(D.conv)} vbW={400} unit="conversations" onHover={setTip} />
        </div>
      </div>

      <ScoreboardAnalytics onHover={setTip} />

      {tip && (
        <div
          className="tooltip"
          style={{ left: tip.x + 14, top: tip.y - 10 }}
          dangerouslySetInnerHTML={{ __html: tip.html }}
        />
      )}
    </>
  );
}
