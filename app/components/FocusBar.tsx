"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { getPhoneState } from "./phoneClient";

/**
 * Sidebar Focus meter (Kyle 12/8): today's productive share vs the goal, live,
 * plus gentle idle nudges — after ~10 min with no input (not on a call, not
 * marked Away) the bar pulses and offers one click: dialer / meeting / showroom;
 * a second nudge at ~25 min. Admin-only while it's dialed in: admins see the
 * rep they're previewing on /focus; reps see their own once
 * rep_focus_enabled is on. Nudges fire only for the rep themself (admins can
 * force one from /focus to see it).
 */
interface Focus { target: number; today: { productivePct: number | null; productiveS: number; observedS: number; engagedS: number; idleS: number } | null; enabled: boolean; rep: string; previewing: boolean }
const hm = (s: number) => { const h = Math.floor(s / 3600), m = Math.round((s % 3600) / 60); return h ? `${h}h${String(m).padStart(2, "0")}` : `${m}m`; };
const NUDGE_1 = 10 * 60_000, NUDGE_2 = 25 * 60_000;

export function FocusBar({ isAdmin }: { isAdmin: boolean }) {
  const [f, setF] = useState<Focus | null>(null);
  const [away, setAway] = useState(false);
  const [hasRep, setHasRep] = useState(false);
  const [nudge, setNudge] = useState<0 | 1 | 2>(0);
  const lastInput = useRef(Date.now());
  const [previewNudge, setPreviewNudge] = useState(false);

  const load = () => {
    let rep = "";
    try { rep = isAdmin ? localStorage.getItem("focusPreviewRep") ?? "" : ""; } catch {}
    fetch(`/api/me/focus?trend=0${rep ? `&rep=${encodeURIComponent(rep)}` : ""}`).then((r) => (r.ok ? r.json() : null)).then((d) => d && setF(d)).catch(() => {});
    fetch("/api/me/desk").then((r) => (r.ok ? r.json() : null)).then((d) => { if (d) { setHasRep(!!d.eligible); setAway(!!d.current); } }).catch(() => {});
  };
  useEffect(() => { void load(); const iv = setInterval(() => { if (!document.hidden) void load(); }, 120_000); return () => clearInterval(iv); }, [isAdmin]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { const h = () => setPreviewNudge(true); window.addEventListener("focus-nudge-preview", h); return () => window.removeEventListener("focus-nudge-preview", h); }, []);

  // Idle clock: any input resets it. Evaluate every 30s.
  useEffect(() => {
    const bump = () => { lastInput.current = Date.now(); if (nudge) setNudge(0); };
    const evs: (keyof WindowEventMap)[] = ["pointerdown", "keydown", "wheel", "touchstart"];
    evs.forEach((e) => window.addEventListener(e, bump, { passive: true }));
    const iv = setInterval(() => {
      const nudgesOn = hasRep && !!f?.enabled && !f.previewing;
      if (!nudgesOn || away || document.hidden || getPhoneState().callPhase !== "none") return;
      const idle = Date.now() - lastInput.current;
      setNudge(idle >= NUDGE_2 ? 2 : idle >= NUDGE_1 ? 1 : 0);
    }, 30_000);
    return () => { evs.forEach((e) => window.removeEventListener(e, bump)); clearInterval(iv); };
  }, [hasRep, f?.enabled, f?.previewing, away, nudge]);

  // Admin preview only while reps can't see it; once reps have it, the bar is theirs alone (Kyle 12/8).
  const show = isAdmin ? !!f && !f.enabled : hasRep && !!f?.enabled;
  if (!show || !f) return null;
  const p = f.today?.productivePct ?? null;
  const color = p == null ? "var(--text-3)" : p >= f.target ? "var(--good)" : p >= f.target - 0.15 ? "var(--warn)" : "var(--crit)";
  const level = previewNudge ? 2 : nudge;
  const markAway = async (reason: "meeting" | "showroom") => {
    await fetch("/api/me/desk", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ reason }) }).catch(() => {});
    setNudge(0); setPreviewNudge(false); setAway(true);
  };

  return (
    <div className={`focusbar${level ? " nudge" : ""}${level === 2 ? " strong" : ""}`} title={f.today ? `${hm(f.today.productiveS)} productive of ${hm(f.today.observedS)} observed · ${hm(f.today.engagedS)} on the phone · ${hm(f.today.idleS)} idle` : "Nothing recorded yet today"}>
      <Link href="/focus" className="focusbar-row">
        <span className="focusbar-label">Focus{f.previewing ? ` · ${f.rep.split("@")[0]}` : ""}</span>
        <span className="focusbar-pct" style={{ color }}>{p == null ? "—" : `${Math.round(p * 100)}%`}</span>
        <span className="focusbar-goal">/ {Math.round(f.target * 100)}%</span>
      </Link>
      <div className="focusbar-track"><div className="focusbar-fill" style={{ width: `${Math.min(100, (p ?? 0) * 100)}%`, background: color }} /><div className="focusbar-tick" style={{ left: `${f.target * 100}%` }} /></div>
      {level > 0 && (
        <div className="focusbar-nudge">
          <div>{level === 2 ? "Still here? Nothing's been logged for a while." : "Quiet for 10 minutes — what's next?"}</div>
          <div className="focusbar-acts">
            <Link href="/dialer" className="btn" onClick={() => { setNudge(0); setPreviewNudge(false); }}>📞 Dialer</Link>
            <button className="btn ghost" onClick={() => void markAway("meeting")}>🗓 Meeting</button>
            <button className="btn ghost" onClick={() => void markAway("showroom")}>🚙 Show room</button>
            {previewNudge && <button className="btn ghost" onClick={() => setPreviewNudge(false)}>✕</button>}
          </div>
        </div>
      )}
    </div>
  );
}
