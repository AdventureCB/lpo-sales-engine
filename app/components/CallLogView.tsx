"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { useRoster } from "./useRoster";
import { newOutboundCall } from "./phoneClient";
import { openChat } from "./chatDockStore";

interface CallEntry {
  id: string;
  at: string;
  direction: "incoming" | "outgoing" | null;
  status: string | null;
  missed: boolean;
  durationS: number | null;
  rep: string | null;
  peer: string | null;
  contactName: string | null;
  ownerVersion?: string | null;
  crmDealId: string | null;
  dealTitle: string | null;
  disposition: string | null;
  classification: string | null;
  quality: { avg_loss_pct?: number; max_jitter_ms?: number } | null;
  hasTranscript: boolean;
  vm: boolean;
  vmUrl: string | null;
  transcript: string | null;
}

type Filter = "all" | "missed" | "incoming" | "outgoing";

function fmtWhen(iso: string) {
  const d = new Date(iso);
  const today = new Date();
  const sameDay = d.toDateString() === today.toDateString();
  const time = d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  if (sameDay) return time;
  return `${d.toLocaleDateString([], { month: "short", day: "numeric" })} ${time}`;
}

function fmtDur(s: number | null) {
  if (s == null) return "—";
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

const DISPO_LABEL: Record<string, string> = {
  connected: "✅ Connected",
  vm_dropped: "🎙 VM left",
  no_answer: "📵 No answer",
  bad_number: "🚫 Bad number",
  callback: "📅 Callback",
  confirmation: "📋 Confirmation call",
};

export function CallLogView({ isAdmin = false }: { isAdmin?: boolean }) {
  const router = useRouter();
  const [calls, setCalls] = useState<CallEntry[] | null>(null);
  const [filter, setFilter] = useState<Filter>("all");
  const [error, setError] = useState<string | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  // Admin: one rep's calls (remembered per browser).
  const roster = useRoster();
  const [repSel, setRepSel] = useState<string>(() => { try { return sessionStorage.getItem("callLogRep") ?? ""; } catch { return ""; } });
  const pickRep = (v: string) => { setRepSel(v); setCalls(null); try { sessionStorage.setItem("callLogRep", v); } catch {} };

  useEffect(() => {
    let live = true;
    const load = () => {
      const params = new URLSearchParams();
      if (filter === "missed") params.set("missed", "1");
      if (isAdmin && repSel) params.set("rep", repSel);
      const qs = params.toString() ? `?${params}` : "";
      fetch(`/api/phone/calls${qs}`)
        .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
        .then((d) => live && setCalls(d.calls))
        .catch((e) => live && setError(String(e)));
    };
    load();
    const iv = setInterval(load, 30_000);
    return () => {
      live = false;
      clearInterval(iv);
    };
  }, [filter, repSel]); // eslint-disable-line react-hooks/exhaustive-deps

  const shown = (calls ?? []).filter((c) => {
    if (filter === "incoming") return c.direction === "incoming";
    if (filter === "outgoing") return c.direction === "outgoing";
    return true; // "all" and "missed" (missed is server-filtered)
  });
  const missedCount = (calls ?? []).filter((c) => c.missed).length;

  if (error) return <div className="viewsub">Couldn’t load the call log: {error}</div>;

  return (
    <>
      <h2 className="viewtitle">Call log</h2>
      <div className="viewsub" style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
        <span>
          {isAdmin && repSel ? `${roster.active.find((r) => r.email === repSel)?.name ?? repSel}'s calls — both directions.` : "Every call across the team — both directions, all lines."}
          {filter === "all" && missedCount > 0 && (
            <b style={{ color: "var(--crit)" }}> · {missedCount} missed recently</b>
          )}
        </span>
        {isAdmin && (
          <select className="vmsel" style={{ width: "auto", padding: "3px 8px", fontSize: 13 }} value={repSel} onChange={(e) => pickRep(e.target.value)} title="Show one rep's calls">
            <option value="">All reps</option>
            {roster.active.filter((r) => r.email).map((r) => <option key={r.id} value={r.email!}>{r.name}</option>)}
          </select>
        )}
      </div>

      <div className="range-toggle">
        {(
          [
            ["all", "All"],
            ["missed", "📵 Missed"],
            ["incoming", "↙ Inbound"],
            ["outgoing", "↗ Outbound"],
          ] as [Filter, string][]
        ).map(([key, label]) => (
          <button key={key} className={filter === key ? "active" : ""} onClick={() => setFilter(key)}>
            {label}
          </button>
        ))}
      </div>

      <div className="card" style={{ padding: 0 }}>
        {calls === null && <div className="viewsub" style={{ padding: 16 }}>Loading…</div>}
        {calls !== null && shown.length === 0 && (
          <div className="viewsub" style={{ padding: 16, marginBottom: 0 }}>No calls match.</div>
        )}
        {shown.map((c, i) => {
          const expandable = Boolean(c.vmUrl || c.transcript);
          const open = openId === c.id;
          return (
            <div key={c.id} style={{ borderBottom: i < shown.length - 1 ? "1px solid var(--border-soft)" : "none" }}>
              <div
                onClick={() => {
                  if (expandable) setOpenId(open ? null : c.id);
                  else if (c.crmDealId) router.push(`/crm/deal/${c.crmDealId}`);
                }}
                style={{
                  display: "grid",
                  gridTemplateColumns: "34px 1.4fr 1fr 90px 1fr 130px",
                  gap: 10,
                  alignItems: "center",
                  padding: "11px 16px",
                  cursor: expandable || c.crmDealId ? "pointer" : "default",
                  fontSize: 14.5,
                }}
                title={expandable ? (open ? "Collapse" : c.vm ? "Play voicemail / read transcript" : "Read transcript") : c.crmDealId ? `Open deal: ${c.dealTitle}` : undefined}
              >
                <span style={{ fontSize: 16 }}>
                  {c.vm ? "📼" : c.missed ? "📵" : c.direction === "incoming" ? "↙️" : "↗️"}
                </span>
                <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  <b style={{ color: c.missed ? "var(--crit)" : "var(--text-1)" }}>
                    {c.contactName ?? c.peer ?? "Unknown"}
                  </b>
                  {c.contactName && c.peer && (
                    <span style={{ color: "var(--text-3)", marginLeft: 8, fontSize: 13 }}>{c.peer}</span>
                  )}
                  {c.ownerVersion && (
                    <span className="tx-chip owner" style={{ marginLeft: 8, verticalAlign: 1 }} title="Camper owner (Demo Finder data)">🚙 {c.ownerVersion === "both" ? "V1+V2" : c.ownerVersion.toUpperCase()} owner</span>
                  )}
                </span>
                <span style={{ color: "var(--text-2)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  {c.rep ?? "—"}
                </span>
                <span style={{ color: "var(--text-2)", fontVariantNumeric: "tabular-nums" }}>
                  {c.missed && !c.vm ? "missed" : fmtDur(c.durationS)}
                </span>
                <span style={{ color: "var(--text-3)", fontSize: 13.5, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", display: "flex", alignItems: "center", gap: 8 }}>
                  {/* Click-to-call / text the number straight from the log (rep ask 12/8) — no manual dial needed for a missed call from a new number. */}
                  {c.peer && (
                    <>
                      <button
                        className="btn ghost"
                        style={{ padding: "3px 8px", fontSize: 13, flexShrink: 0 }}
                        title={`Call ${c.peer} on the softphone`}
                        onClick={(e) => { e.stopPropagation(); void newOutboundCall(c.peer!).catch(() => {}); }}
                      >
                        📞
                      </button>
                      <button
                        className="btn ghost"
                        style={{ padding: "3px 8px", fontSize: 13, flexShrink: 0 }}
                        title={`Text ${c.peer}`}
                        onClick={(e) => { e.stopPropagation(); openChat({ phone: c.peer!, name: c.contactName ?? null, dealId: c.crmDealId ?? null }); }}
                      >
                        💬
                      </button>
                    </>
                  )}
                  {c.crmDealId && (
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        router.push(`/crm/deal/${c.crmDealId}`);
                      }}
                      title={c.dealTitle ? `Open deal: ${c.dealTitle}` : "Open deal"}
                      style={{ flexShrink: 0, padding: "2px 9px", fontSize: 12.5, borderRadius: 6, border: "1px solid var(--border-soft)", background: "transparent", color: "var(--accent)", cursor: "pointer" }}
                    >
                      📂 Deal
                    </button>
                  )}
                  <span style={{ overflow: "hidden", textOverflow: "ellipsis" }}>
                    {c.disposition
                      ? DISPO_LABEL[c.disposition] ?? c.disposition
                      : c.classification ?? c.status ?? ""}
                    {c.vmUrl && " · 🔊"}
                    {c.hasTranscript && " · 📝"}
                    {c.quality?.avg_loss_pct != null && ` · 📶 ${c.quality.avg_loss_pct}%`}
                  </span>
                  {expandable && <span style={{ marginLeft: "auto" }}>{open ? "▾" : "▸"}</span>}
                </span>
                <span style={{ color: "var(--text-3)", fontSize: 13.5, textAlign: "right", fontVariantNumeric: "tabular-nums" }}>
                  {fmtWhen(c.at)}
                </span>
              </div>
              {open && (
                <div style={{ padding: "0 16px 14px 60px", display: "grid", gap: 10 }}>
                  {c.vmUrl && (
                    // eslint-disable-next-line jsx-a11y/media-has-caption
                    <audio controls preload="none" src={c.vmUrl} style={{ width: "100%", maxWidth: 480, height: 36 }} />
                  )}
                  {c.transcript && (
                    <div
                      style={{
                        whiteSpace: "pre-wrap",
                        fontSize: 13.5,
                        color: "var(--text-2)",
                        background: "var(--bg-2)",
                        border: "1px solid var(--border-soft)",
                        borderRadius: 8,
                        padding: "10px 12px",
                        maxHeight: 260,
                        overflowY: "auto",
                      }}
                    >
                      {c.transcript}
                    </div>
                  )}
                  {c.crmDealId && (
                    <button
                      className="btn ghost"
                      style={{ justifySelf: "start" }}
                      onClick={(e) => {
                        e.stopPropagation();
                        router.push(`/crm/deal/${c.crmDealId}`);
                      }}
                    >
                      Open deal: {c.dealTitle ?? "→"}
                    </button>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </>
  );
}
