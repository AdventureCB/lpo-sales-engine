"use client";

import { useEffect, useState } from "react";

interface Away { id: string; start_date: string; end_date: string | null; reason: string | null; set_by: string | null }

/**
 * "I'm away" (PTO / sick) — one switch that takes a rep out of every intake
 * engine's rotation and the shared booking link, excludes the days from their
 * routing-weight window, and freezes their share until they're back.
 * Used on My Profile (own) and Settings → Users (admin, with repId).
 */
export function AwayCard({ repId, compact, name }: { repId?: string; compact?: boolean; name?: string }) {
  const q = repId ? `?rep=${encodeURIComponent(repId)}` : "";
  const [data, setData] = useState<{ today: string; away: Away[]; untouched: number } | null>(null);
  const [start, setStart] = useState("");
  const [end, setEnd] = useState("");
  const [reason, setReason] = useState("");
  const [open, setOpen] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const load = () => fetch(`/api/me/away${q}`).then((r) => (r.ok ? r.json() : null)).then((d) => d && setData(d)).catch(() => {});
  useEffect(() => { void load(); }, [repId]); // eslint-disable-line react-hooks/exhaustive-deps

  const today = data?.today ?? new Date().toISOString().slice(0, 10);
  const current = data?.away.find((a) => a.start_date <= today && (!a.end_date || a.end_date >= today));
  const upcoming = (data?.away ?? []).filter((a) => a.start_date > today);
  const post = async (body: Record<string, unknown>) => {
    const r = await fetch("/api/me/away", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...body, ...(repId ? { repId } : {}) }) });
    const d = await r.json().catch(() => ({}));
    setMsg(r.ok ? "✓ Saved" : d.error ?? "Failed");
    setTimeout(() => setMsg(null), 3000);
    if (r.ok) { setOpen(false); setStart(""); setEnd(""); setReason(""); void load(); }
  };
  const fmt = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric" });
  const who = name ? `${name.split(" ")[0]} is` : "You're";

  return (
    <div className={compact ? undefined : "card"} style={compact ? { marginTop: 6 } : { maxWidth: 680, marginTop: 18 }}>
      {!compact && <h3 style={{ margin: "0 0 4px" }}>🌴 Away (PTO / sick)</h3>}
      {!compact && (
        <p className="viewsub" style={{ marginTop: 0 }}>
          While you&apos;re away, no new leads are routed to you and the shared booking link skips you. Those days don&apos;t count against your lead-handling numbers, and your routing share is held where it was until you&apos;re back.
        </p>
      )}
      <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", fontSize: 13.5 }}>
        {current ? (
          <>
            <span style={{ color: "#d99a2b", fontWeight: 700 }}>🌴 {who} away {current.end_date ? `${fmt(current.start_date)} – ${fmt(current.end_date)}` : `since ${fmt(current.start_date)} (until turned off)`}{current.reason ? ` · ${current.reason}` : ""}</span>
            <button className="btn primary" style={{ padding: "4px 12px", fontSize: 13 }} onClick={() => void post({ clearId: current.id })}>I&apos;m back</button>
          </>
        ) : (
          <>
            <span style={{ color: "var(--text-3)" }}>{name ? `${name.split(" ")[0]} is` : "You're"} in rotation.</span>
            <button className="btn ghost" style={{ padding: "4px 12px", fontSize: 13 }} onClick={() => { setOpen((v) => !v); setStart(today); }}>🌴 Set away</button>
            <button className="btn ghost" style={{ padding: "4px 12px", fontSize: 13 }} title="Out today only" onClick={() => void post({ start: today, end: today, reason: "sick day" })}>🤒 Out today</button>
          </>
        )}
        {msg && <span style={{ color: "var(--good)", fontSize: 12.5 }}>{msg}</span>}
      </div>
      {open && !current && (
        <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap", marginTop: 8 }}>
          <input className="vmsel" type="date" style={{ width: "auto" }} value={start} onChange={(e) => setStart(e.target.value)} />
          <span style={{ color: "var(--text-3)" }}>→</span>
          <input className="vmsel" type="date" style={{ width: "auto" }} value={end} onChange={(e) => setEnd(e.target.value)} placeholder="open-ended" />
          <input className="vmsel" style={{ width: 180 }} placeholder="Reason (optional)" value={reason} onChange={(e) => setReason(e.target.value)} />
          <button className="btn primary" style={{ padding: "5px 12px", fontSize: 13 }} disabled={!start} onClick={() => void post({ start, end: end || null, reason })}>Save</button>
          <button className="btn ghost" style={{ padding: "5px 10px", fontSize: 13 }} onClick={() => setOpen(false)}>Cancel</button>
          <span style={{ fontSize: 11.5, color: "var(--text-3)", flexBasis: "100%" }}>Leave the end blank for &quot;until I turn it off&quot;.</span>
        </div>
      )}
      {upcoming.length > 0 && (
        <div style={{ marginTop: 6, fontSize: 12.5, color: "var(--text-2)" }}>
          Upcoming: {upcoming.map((a) => <span key={a.id} style={{ marginRight: 10 }}>{fmt(a.start_date)}{a.end_date ? ` – ${fmt(a.end_date)}` : "+"}{a.reason ? ` (${a.reason})` : ""} <button className="btn ghost" style={{ padding: "0 6px", fontSize: 11.5 }} onClick={() => void post({ clearId: a.id })}>✕</button></span>)}
        </div>
      )}
      {current && (data?.untouched ?? 0) > 0 && (
        <div style={{ marginTop: 6, fontSize: 12.5, color: "var(--crit)" }}>
          ⚠ {data!.untouched} recent lead{data!.untouched === 1 ? "" : "s"} assigned to {name ? name.split(" ")[0] : "you"} {data!.untouched === 1 ? "has" : "have"} never been attempted — they&apos;ll sit until {name ? "they're" : "you're"} back{name ? " unless an admin redistributes them (Settings → Users → Redistribute)" : ""}.
        </div>
      )}
    </div>
  );
}
