"use client";

import { useEffect, useState } from "react";

type Reason = "meeting" | "showroom" | "other";
interface Current { id: string; reason: Reason; note: string | null; startedAt: string }

const LABEL: Record<Reason, string> = { meeting: "In a meeting", showroom: "In the showroom", other: "Away" };
const ICON: Record<Reason, string> = { meeting: "🗓", showroom: "🚙", other: "⏱" };

/**
 * Pinned at the bottom of the sidebar (Kyle 12/5): "Away from desk" opens
 * Meeting / Show room / Other (+ what), starts a timer, and End closes it.
 * Sessions show as their own block on the admin Engagement page so working
 * time off the computer isn't read as idle. Hidden for logins without a
 * rep profile. State is server-side (one open session per rep) so every
 * window of the app agrees.
 */
export function DeskAwayButton() {
  const [eligible, setEligible] = useState(false);
  const [current, setCurrent] = useState<Current | null>(null);
  const [pick, setPick] = useState(false);
  const [other, setOther] = useState(false);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [, setTick] = useState(0);

  const load = () => fetch("/api/me/desk").then((r) => (r.ok ? r.json() : null)).then((d) => { if (d) { setEligible(!!d.eligible); setCurrent(d.current ?? null); } }).catch(() => {});
  useEffect(() => { void load(); const iv = setInterval(() => { if (!document.hidden) void load(); }, 60_000); return () => clearInterval(iv); }, []);
  // Running clock while away.
  useEffect(() => { if (!current) return; const iv = setInterval(() => setTick((t) => t + 1), 1000); return () => clearInterval(iv); }, [current]);

  const post = async (body: Record<string, unknown>) => {
    setBusy(true);
    const r = await fetch("/api/me/desk", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).then((x) => x.json()).catch(() => null);
    setBusy(false);
    if (r && !r.error) { setCurrent(r.current ?? null); setPick(false); setOther(false); setNote(""); }
  };

  if (!eligible) return null;

  if (current) {
    const s = Math.max(0, Math.round((Date.now() - Date.parse(current.startedAt)) / 1000));
    const clock = `${Math.floor(s / 3600) ? `${Math.floor(s / 3600)}:` : ""}${String(Math.floor((s % 3600) / 60)).padStart(Math.floor(s / 3600) ? 2 : 1, "0")}:${String(s % 60).padStart(2, "0")}`;
    return (
      <div className="deskaway on">
        <div className="deskaway-row">
          <span className="deskaway-dot" />
          <span className="deskaway-label" title={current.note ?? undefined}>{ICON[current.reason]} {current.reason === "other" && current.note ? current.note : LABEL[current.reason]}</span>
          <span className="deskaway-clock">{clock}</span>
        </div>
        <button className="btn deskaway-end" disabled={busy} onClick={() => void post({ end: true })}>I'm back</button>
      </div>
    );
  }

  if (pick) {
    return (
      <div className="deskaway pick">
        <div className="deskaway-title">Away from desk — doing what?</div>
        {!other ? (
          <div className="deskaway-opts">
            <button className="btn" disabled={busy} onClick={() => void post({ reason: "meeting" })}>🗓 Meeting</button>
            <button className="btn" disabled={busy} onClick={() => void post({ reason: "showroom" })}>🚙 Show room</button>
            <button className="btn" disabled={busy} onClick={() => setOther(true)}>⏱ Other…</button>
          </div>
        ) : (
          <div className="deskaway-opts">
            <input className="vmsel" autoFocus placeholder="What are you doing?" value={note} maxLength={140} onChange={(e) => setNote(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && note.trim()) void post({ reason: "other", note }); if (e.key === "Escape") setOther(false); }} />
            <button className="btn primary" disabled={busy || !note.trim()} onClick={() => void post({ reason: "other", note })}>Start</button>
          </div>
        )}
        <button className="deskaway-cancel" onClick={() => { setPick(false); setOther(false); }}>cancel</button>
      </div>
    );
  }

  return (
    <button className="deskaway btn" onClick={() => setPick(true)} title="Log time you're working away from the computer (meeting, showroom, other) so it isn't read as idle">
      ☕ Away from desk
    </button>
  );
}
