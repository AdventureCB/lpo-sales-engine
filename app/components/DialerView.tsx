"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { ensurePhone, getPhoneState, newOutboundCall, setOutboundHandler, subscribePhone, hangupOutbound, takeOverPhone } from "./phoneClient";
import type { VmDrop } from "./VmPanel";
import { DealDetailView, prefetchDeal, fmtWhen, BAND_COLOR, humanize, type AiProfile, type DialerDeal } from "./DealDetailView";
import { timedIso } from "@/lib/allday";
import { normalizePhone } from "@/lib/identity";
import { TimeSelect } from "./TimeSelect";
import MentionInput from "./MentionInput";
import { setExtraLock } from "./PageLock";

declare global {
  interface Window {
    __TAURI__?: { core: { invoke: (cmd: string, args?: Record<string, unknown>) => Promise<unknown> } };
  }
}

interface Queue {
  id: string;
  name: string;
  is_primary: boolean;
  count: number | null;
}

interface Lead {
  dealId: number;
  title: string;
  personName: string | null;
  phone: string | null;
  stageName: string;
  updateTime?: string | null;
  hot: boolean;
  hotReason: string | null;
  callable?: boolean; // search results: sales can't dial other reps' deals
  status?: string;
  sprintId?: string; // sprint session fields
  crmDealId?: string;
}

type OwnerScope = "mine" | "unassigned" | "both" | "anyone";

const PIPELINES: { id: string; label: string }[] = [
  { id: "", label: "Any pipeline" },
  { id: "6", label: "Intake" },
  { id: "7", label: "Sales / Nurture" },
  { id: "8", label: "Order" },
  { id: "9", label: "Base Camp List" },
  { id: "10", label: "Re-Prospect Pool" },
];

const STAGES_BY_PIPE: Record<string, { id: string; label: string }[]> = {
  "": [],
  "6": [
    { id: "44", label: "Intake- Needs Qualification" },
    { id: "45", label: "Recovery" },
    { id: "46", label: "Qualified" },
    { id: "47", label: "Waiting on Timing" },
  ],
  "7": [
    { id: "48", label: "Qualified" },
    { id: "55", label: "Warm" },
    { id: "54", label: "Cold" },
    { id: "56", label: "Hot" },
    { id: "50", label: "Deposit Placed" },
  ],
  "8": [
    { id: "51", label: "Deposit Placed" },
    { id: "52", label: "Confirmation Scheduled" },
    { id: "53", label: "Confirmed (Won)" },
  ],
  "9": [
    { id: "57", label: "Price" },
    { id: "58", label: "Shipping" },
    { id: "59", label: "Straight pop" },
    { id: "60", label: "Timing" },
    { id: "61", label: "Other" },
  ],
  "10": [
    { id: "62", label: "Lead Pool" },
    { id: "64", label: "Email Only" },
    { id: "63", label: "Archive/Do Not Call" },
  ],
};

const DISPOSITIONS: [string, string, string][] = [
  ["connected", "1", "✅ Connected"],
  ["vm_dropped", "2", "🎙 VM left"],
  ["bad_number", "3", "🚫 Bad number"],
  ["callback", "4", "📅 Callback set"],
  ["confirmation", "5", "📋 Confirmation call"],
  ["no_answer", "6", "📵 No answer"],
];

function fmtClock(sec: number) {
  return `${String(Math.floor(sec / 60)).padStart(2, "0")}:${String(sec % 60).padStart(2, "0")}`;
}

/** Progressive (555) 123-4567 formatting for the keypad display. */
function fmtDialed(digits: string) {
  const n = digits.replace(/^1/, "");
  if (!n) return "";
  if (n.length <= 3) return `(${n}`;
  if (n.length <= 6) return `(${n.slice(0, 3)}) ${n.slice(3)}`;
  return `(${n.slice(0, 3)}) ${n.slice(3, 6)}-${n.slice(6, 10)}`;
}

/** Editable contact NAME in the lead card (contact rename op). */
function LeadName({ deal, name, onSaved }: { deal: DialerDeal; name: string; onSaved: (n: string) => void }) {
  const [edit, setEdit] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const save = async () => {
    const v = (edit ?? "").trim();
    setEdit(null);
    if (!v || v === name || !deal.contact) return;
    setBusy(true);
    const [first, ...rest] = v.split(/\s+/);
    await fetch("/api/crm/contact", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ contactId: deal.contact.id, op: "rename", firstName: first, lastName: rest.join(" ") }),
    }).catch(() => null);
    await deal.refresh();
    onSaved(v);
    setBusy(false);
  };
  if (edit !== null) {
    return (
      <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
        <input className="vmsel" autoFocus style={{ fontSize: 18, fontWeight: 700, width: 260 }} value={edit} disabled={busy}
          onChange={(e) => setEdit(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter") void save(); if (e.key === "Escape") setEdit(null); }} />
        <button className="btn primary" style={{ padding: "3px 10px", fontSize: 12.5 }} disabled={busy} onClick={() => void save()}>Save</button>
        <button className="btn ghost" style={{ padding: "3px 8px", fontSize: 12.5 }} disabled={busy} onClick={() => setEdit(null)}>✕</button>
      </div>
    );
  }
  return (
    <div className="lead-name" style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
      {name || <span style={{ color: "var(--text-3)" }}>Add name</span>}
      {deal.contact && (
        <button className="btn ghost" style={{ padding: "0 7px", fontSize: 12 }} title="Edit name" onClick={() => setEdit(name)}>✎</button>
      )}
    </div>
  );
}

/** Editable DEAL TITLE in the lead card (deal rename). */
function LeadTitle({ deal, title, onSaved }: { deal: DialerDeal; title: string; onSaved: (t: string) => void }) {
  const [edit, setEdit] = useState<string | null>(null);
  const save = async () => {
    const v = (edit ?? "").trim();
    setEdit(null);
    if (!v || v === title) return;
    await deal.update({ title: v });
    onSaved(v);
  };
  if (edit !== null) {
    return (
      <span style={{ display: "inline-flex", gap: 6, alignItems: "center" }}>
        <input className="vmsel" autoFocus style={{ fontSize: 13.5, width: 240, padding: "2px 8px" }} value={edit}
          onChange={(e) => setEdit(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter") void save(); if (e.key === "Escape") setEdit(null); }} />
        <button className="btn primary" style={{ padding: "2px 9px", fontSize: 12 }} onClick={() => void save()}>Save</button>
        <button className="btn ghost" style={{ padding: "2px 7px", fontSize: 12 }} onClick={() => setEdit(null)}>✕</button>
      </span>
    );
  }
  return (
    <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
      {title}
      <button className="btn ghost" style={{ padding: "0 6px", fontSize: 11.5 }} title="Edit deal title" onClick={() => setEdit(title)}>✎</button>
    </span>
  );
}

/** Email on file, editable in place — lives right under the name/phone in the
 * lead card so reps can verify/fix it while on the call. Saves through the
 * same contact ops as the deal page's Contact card. */
function LeadEmail({ deal }: { deal: DialerDeal }) {
  const [edit, setEdit] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const email = deal.contact?.email ?? null;

  const save = async () => {
    const v = (edit ?? "").trim();
    setEdit(null);
    if (!v || v === email || !deal.contact) return;
    setBusy(true);
    await fetch("/api/crm/contact", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(
        email
          ? { contactId: deal.contact.id, op: "edit_email", value: email, newValue: v }
          : { contactId: deal.contact.id, email: v }
      ),
    }).catch(() => null);
    await deal.refresh();
    setBusy(false);
  };

  if (edit !== null) {
    return (
      <div style={{ display: "flex", gap: 6, alignItems: "center", marginTop: 4 }}>
        <span style={{ fontSize: 13 }}>✉️</span>
        <input
          className="vmsel"
          type="email"
          autoFocus
          style={{ width: 240, padding: "3px 8px", fontSize: 13 }}
          placeholder="email@example.com"
          value={edit}
          disabled={busy}
          onChange={(e) => setEdit(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") void save();
            if (e.key === "Escape") setEdit(null);
          }}
        />
        <button className="btn primary" style={{ padding: "3px 10px", fontSize: 12.5 }} disabled={busy} onClick={() => void save()}>
          Save
        </button>
        <button className="btn ghost" style={{ padding: "3px 8px", fontSize: 12.5 }} disabled={busy} onClick={() => setEdit(null)}>
          Cancel
        </button>
      </div>
    );
  }
  return (
    <div style={{ display: "flex", gap: 6, alignItems: "center", marginTop: 4, fontSize: 13, color: "var(--text-2)" }}>
      <span>✉️</span>
      {email ? <span style={{ userSelect: "text" }}>{email}</span> : <span style={{ color: "var(--text-3)" }}>no email on file</span>}
      <button
        className="btn ghost"
        style={{ padding: "1px 8px", fontSize: 12 }}
        title={email ? "Edit email" : "Add email"}
        onClick={() => setEdit(email ?? "")}
      >
        {email ? "✎" : "＋ add"}
      </button>
    </div>
  );
}

type LeadPhoneEntry = { value: string; e164?: string; primary?: boolean; bad?: boolean };

/** Same rule as the queue builder (lib/dialer.ts pickPhone): non-bad primary,
 * else first non-bad — so the lead card dials exactly what a fresh queue would. */
function pickDialPhone(phones: LeadPhoneEntry[]): string | null {
  const ok = (phones ?? []).filter((p) => !p.bad);
  const raw = ok.find((p) => p.primary && p.e164)?.e164 ?? ok.find((p) => p.e164)?.e164 ?? ok.find((p) => p.value)?.value ?? null;
  return normalizePhone(raw);
}

/** Phones on file, in the lead card. ★ = make primary (the dialer follows at
 * once — lead.phone is recomputed from the server's returned phones, no queue
 * reload), ＋ add = new number, 📞 = dial that one for THIS call only. Saves
 * through the same contact ops as the deal page's Contact card. */
function LeadPhone({
  deal,
  current,
  canDial,
  onDialNumber,
  onDial,
}: {
  deal: DialerDeal;
  current: string | null;
  canDial: boolean;
  onDialNumber: (phone: string | null) => void;
  onDial: (num: string) => void;
}) {
  const [adding, setAdding] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const good = (deal.contact?.phones ?? []).filter((p) => !p.bad);
  const keyOf = (p: LeadPhoneEntry) => p.e164 ?? p.value;

  const post = async (payload: Record<string, unknown>) => {
    if (!deal.contact) return false;
    setBusy(true);
    setErr(null);
    const r = await fetch("/api/crm/contact", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ contactId: deal.contact.id, ...payload }),
    }).catch(() => null);
    const d = await r?.json().catch(() => ({}));
    if (r?.ok) {
      onDialNumber(pickDialPhone((d?.phones as LeadPhoneEntry[]) ?? []));
      await deal.refresh();
    } else {
      setErr(d?.error ?? "Save failed");
    }
    setBusy(false);
    return Boolean(r?.ok);
  };

  const saveAdd = async () => {
    const v = normalizePhone(adding ?? "");
    if (!v) {
      setErr("Enter a 10-digit phone number");
      return;
    }
    if (await post({ phone: v })) setAdding(null);
  };

  return (
    <span style={{ display: "inline-flex", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
      {good.length === 0 && (current ?? <span style={{ color: "var(--text-3)" }}>no phone on file</span>)}
      {good.map((p) => {
        const num = keyOf(p);
        return (
          <span key={num} style={{ display: "inline-flex", alignItems: "center", gap: 4, fontVariantNumeric: "tabular-nums" }}>
            {num}
            {p.primary ? (
              <span style={{ fontSize: 11, color: "var(--text-3)" }}>· primary</span>
            ) : (
              <button
                className="btn ghost"
                style={{ padding: "0 6px", fontSize: 12 }}
                title="Make this the primary number (the dialer uses it from now on)"
                disabled={busy}
                onClick={() => void post({ op: "set_primary_phone", value: num })}
              >
                ★
              </button>
            )}
            {canDial && num !== current && (
              <button
                className="btn ghost"
                style={{ padding: "0 6px", fontSize: 12 }}
                title="Dial this number for this call only"
                disabled={busy}
                onClick={() => onDial(num)}
              >
                📞
              </button>
            )}
          </span>
        );
      })}
      {adding === null ? (
        <button className="btn ghost" style={{ padding: "1px 8px", fontSize: 12 }} title="Add another phone number" disabled={busy} onClick={() => setAdding("")}>
          ＋ add
        </button>
      ) : (
        <span style={{ display: "inline-flex", gap: 6, alignItems: "center" }}>
          <input
            className="vmsel"
            type="tel"
            autoFocus
            style={{ width: 160, padding: "3px 8px", fontSize: 13 }}
            placeholder="(555) 123-4567"
            value={adding}
            disabled={busy}
            onChange={(e) => setAdding(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") void saveAdd();
              if (e.key === "Escape") setAdding(null);
            }}
          />
          <button className="btn primary" style={{ padding: "3px 10px", fontSize: 12.5 }} disabled={busy || !(adding ?? "").trim()} onClick={() => void saveAdd()}>
            Save
          </button>
          <button className="btn ghost" style={{ padding: "3px 8px", fontSize: 12.5 }} disabled={busy} onClick={() => setAdding(null)}>
            Cancel
          </button>
        </span>
      )}
      {err && <span style={{ fontSize: 12, color: "var(--crit)" }}>{err}</span>}
    </span>
  );
}

export function DialerView({ isAdmin }: { isAdmin: boolean }) {
  const [queues, setQueues] = useState<Queue[]>([]);
  const [activeQueue, setActiveQueue] = useState<Queue | null>(null);
  const [leads, setLeads] = useState<Lead[]>([]);
  const [leadIdx, setLeadIdx] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [queueMeta, setQueueMeta] = useState<{
    skippedNoPhone: number;
    skippedOwnership: number;
    truncated: boolean;
    pool?: { eligible: number; coolingDown: number; leasedByOthers: number };
  } | null>(null);
  const [ownerScope, setOwnerScope] = useState<OwnerScope>(isAdmin ? "anyone" : "both");
  const [nameFilter, setNameFilter] = useState("");
  const [pipeline, setPipeline] = useState("");
  const [stage, setStage] = useState("");
  const [dealStatus, setDealStatus] = useState("open");
  const [queueLabel, setQueueLabel] = useState<string | null>(null);
  const [searchTerm, setSearchTerm] = useState("");
  const [searchResults, setSearchResults] = useState<Lead[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [queuesOpen, setQueuesOpen] = useState(false);

  const [inCall, setInCall] = useState(false);
  // How calls are placed: in-tab browser calling via Telnyx WebRTC — the
  // default since the port (sales numbers left Quo 8/25). Stored legacy Quo
  // choices migrate to browser ONCE at cutover (dialing Quo would silently
  // fail); an explicit re-pick afterwards is honored again.
  const [dialMethod, setDialMethod] = useState<"desktop" | "web" | "browser">("browser");
  useEffect(() => {
    if (!localStorage.getItem("dialMethodPortMigrated")) {
      localStorage.setItem("dialMethodPortMigrated", "1");
      localStorage.setItem("dialMethod", "browser");
      return;
    }
    const m = localStorage.getItem("dialMethod");
    if (m === "web" || m === "desktop") setDialMethod(m);
  }, []);
  const pickDialMethod = (m: "desktop" | "web" | "browser") => {
    setDialMethod(m);
    localStorage.setItem("dialMethod", m);
  };
  const telnyxCallRef = useRef<any>(null);
  const [browserCallState, setBrowserCallState] = useState<string | null>(null);
  const [browserStats, setBrowserStats] = useState<string | null>(null);
  const statsRef = useRef<{ iv: ReturnType<typeof setInterval> | null; prev: { lost: number; recv: number } | null }>({ iv: null, prev: null });
  // Per-call quality aggregate — logged with the disposition.
  const qualityRef = useRef<{ sumLoss: number; maxJitter: number; samples: number }>({ sumLoss: 0, maxJitter: 0, samples: 0 });

  const stopStats = () => {
    if (statsRef.current.iv) clearInterval(statsRef.current.iv);
    statsRef.current = { iv: null, prev: null };
    setBrowserStats(null);
  };

  /** Poll WebRTC inbound stats — makes "it sounded choppy" measurable. */
  const startStats = () => {
    stopStats();
    let misses = 0;
    statsRef.current.iv = setInterval(async () => {
      try {
        const call = telnyxCallRef.current;
        const pc =
          call?.peer?.instance ?? call?.peerConnection ?? call?.session?.peerConnection ?? call?.pc ?? null;
        if (!pc?.getStats) {
          if (++misses === 3) setBrowserStats("stats unavailable in this SDK build");
          return;
        }
        const stats: any[] = [];
        (await pc.getStats()).forEach((s: any) => stats.push(s));
        const inbound = stats.find((s) => s.type === "inbound-rtp" && (s.kind === "audio" || s.mediaType === "audio"));
        if (!inbound) return;
        const prev = statsRef.current.prev;
        statsRef.current.prev = { lost: inbound.packetsLost ?? 0, recv: inbound.packetsReceived ?? 0 };
        if (!prev) return;
        const dLost = (inbound.packetsLost ?? 0) - prev.lost;
        const dRecv = (inbound.packetsReceived ?? 0) - prev.recv;
        const lossPct = dRecv + dLost > 0 ? (100 * dLost) / (dRecv + dLost) : 0;
        const jitterMs = Math.round((inbound.jitter ?? 0) * 1000);
        qualityRef.current.sumLoss += lossPct;
        qualityRef.current.maxJitter = Math.max(qualityRef.current.maxJitter, jitterMs);
        qualityRef.current.samples++;
        setBrowserStats(`▼ loss ${lossPct.toFixed(1)}% · jitter ${jitterMs}ms`);
      } catch {}
    }, 5000);
  };

  // Softphone connection state comes from the app-wide singleton (survives
  // navigation; PhoneDock renders the inbound banner on every page).
  const [telnyxConn, setTelnyxConn] = useState<string>("off");
  useEffect(() => {
    const sync = () => setTelnyxConn(getPhoneState().conn);
    sync();
    const unsub = subscribePhone(sync);
    return unsub;
  }, []);

  // The dialer owns OUTBOUND call state — register its handler with the
  // singleton while mounted.
  useEffect(() => {
    setOutboundHandler((c: any, s: string) => {
      telnyxCallRef.current = c; // notifications carry the live call object
      if (s === "active") {
        setBrowserCallState("active");
        startStats();
      }
      if (s === "ringing" || s === "trying" || s === "requesting") setBrowserCallState("ringing");
      if (s === "hangup" || s === "destroy") {
        setBrowserCallState(null);
        telnyxCallRef.current = null;
        stopStats();
        hangUp();
      }
    });
    return () => setOutboundHandler(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Browser mode keeps the connection warm so inbound calls ring anywhere.
  useEffect(() => {
    if (dialMethod === "browser") {
      ensurePhone().catch((e) => console.error("telnyx connect", e));
    }
  }, [dialMethod]);

  /** In-app call via Telnyx WebRTC — the post-Quo path being piloted. */
  const browserCall = async (phone: string) => {
    setBrowserCallState("connecting");
    try {
      // Pre-flight: surface mic problems BEFORE the call instead of a
      // mysterious drop at answer time (blocked mic rings fine, then dies).
      try {
        const mic = await navigator.mediaDevices.getUserMedia({ audio: true });
        mic.getTracks().forEach((t) => t.stop());
      } catch (me: any) {
        const blocked = me?.name === "NotAllowedError" || me?.name === "PermissionDeniedError";
        setBrowserCallState(
          blocked
            ? "error: microphone blocked — click the mic/camera icon by the address bar, choose Allow, reload, and dial again"
            : `error: microphone unavailable (${me?.name ?? "unknown"}) — check input device in system settings`
        );
        hangUp();
        return;
      }
      const call = await newOutboundCall(phone);
      telnyxCallRef.current = call;
      setBrowserCallState("ringing");
    } catch (e) {
      setBrowserCallState(`error: ${e instanceof Error ? e.message : String(e)}`);
    }
  };
  const [awaitingDispo, setAwaitingDispo] = useState(false);
  const [callSec, setCallSec] = useState(0);
  // After a disposition is logged, pause on a review step (send an email, add
  // another activity, tidy the deal) before advancing — unless the rep opts
  // into fast auto-advance.
  const [awaitingNext, setAwaitingNext] = useState(false);
  const [nextScheduled, setNextScheduled] = useState(false);
  const [autoAdv, setAutoAdv] = useState(false);
  const [sess, setSess] = useState({ dials: 0, conn: 0, vm: 0, talkS: 0 });
  const [dealRefresh, setDealRefresh] = useState(0); // remounts the embedded deal view

  // AI profile for the current lead — surfaced up from the embedded deal view.
  // Summary shows in the lead card; confidence/archetypes in the right panel.
  const [leadProfile, setLeadProfile] = useState<{ profile: AiProfile | null; stale: boolean; building: boolean }>({ profile: null, stale: false, building: false });

  // Free-text feedback from the dialer card → pinned fact + immediate re-read.
  const [aiNoteOpen, setAiNoteOpen] = useState(false);
  const [aiNoteText, setAiNoteText] = useState("");
  const [aiNoteBusy, setAiNoteBusy] = useState(false);
  const sendAiNote = async () => {
    const dealId = lead?.crmDealId;
    if (!dealId || !aiNoteText.trim() || aiNoteBusy) return;
    setAiNoteBusy(true);
    try {
      const r = await fetch("/api/ai/profile-correction", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ dealId, op: "note", key: aiNoteText.trim() }),
      });
      const d = await r.json().catch(() => ({}));
      if (d?.profile) setLeadProfile((lp) => ({ ...lp, profile: d.profile }));
      setAiNoteText("");
      setAiNoteOpen(false);
    } finally {
      setAiNoteBusy(false);
    }
  };

  // Rep correction from the dialer card: pin server-side + drop locally.
  const correctProfile = (op: string, key: string) => {
    const dealId = lead?.crmDealId;
    if (!dealId) return;
    void fetch("/api/ai/profile-correction", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ dealId, op, key }),
    }).catch(() => {});
    setLeadProfile((lp) => {
      const p: any = lp.profile;
      if (!p) return lp;
      const next = { ...p };
      if (op === "archetype_wrong") next.archetypes = (p.archetypes ?? []).filter((a: any) => a.key !== key);
      if (op === "tag_remove") next.tags = (p.tags ?? []).filter((t: string) => t.toLowerCase() !== key.toLowerCase());
      if (op === "attribute_clear") {
        next.attributes = { ...(p.attributes ?? {}) };
        delete next.attributes[key];
      }
      return { ...lp, profile: next };
    });
  };
  const handleProfile = useCallback((p: { profile: AiProfile | null; stale: boolean; building: boolean }) => setLeadProfile(p), []);
  const [aiExpanded, setAiExpanded] = useState(false);
  // Right-rail host: the embedded deal view portals its Timeline here (above
  // the buyer profile) so recent activity is visible without scrolling.
  const [timelineHost, setTimelineHost] = useState<HTMLElement | null>(null);
  const [aiRefreshing, setAiRefreshing] = useState(false);

  // Deal meta (pipeline/stage/source/value/record) surfaced from the embedded
  // deal view so the dialer can render it in its own chrome.
  const [leadDeal, setLeadDeal] = useState<DialerDeal | null>(null);
  const handleDeal = useCallback((d: DialerDeal | null) => setLeadDeal(d), []);
  const [pipelineSel, setPipelineSel] = useState<string | null>(null); // dialer pipeline→stage filter
  const [valueEdit, setValueEdit] = useState<string | null>(null);

  // ── Momentum: today's totals, personal best, streak (goal-gradient) ──
  const [today, setToday] = useState<{
    goal: number;
    bonusGoal: number;
    talkGoalMin: number;
    dialsToday: number;
    connectsToday: number;
    talkSecToday: number;
    bestDials: number;
    bestDay: string | null;
    streak: number;
  } | null>(null);
  const loadToday = useCallback(() => {
    fetch("/api/dialer/today")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => d?.stats && setToday(d.stats))
      .catch(() => {});
  }, []);
  useEffect(() => {
    loadToday();
    const iv = setInterval(loadToday, 60_000);
    return () => clearInterval(iv);
  }, [loadToday]);

  // ── Micro-rewards: instant feedback per disposition, rare milestones ──
  const [rewards, setRewards] = useState<{ id: number; label: string }[]>([]);
  const [milestone, setMilestone] = useState<string | null>(null);
  const [burstKey, setBurstKey] = useState(0);
  const [popKey, setPopKey] = useState(0);
  const rewardIdRef = useRef(0);
  const pushReward = (label: string) => {
    const id = ++rewardIdRef.current;
    setRewards((rs) => [...rs, { id, label }]);
    setTimeout(() => setRewards((rs) => rs.filter((r) => r.id !== id)), 950);
  };
  const celebrate = (msg: string) => {
    setMilestone(msg);
    setBurstKey((k) => k + 1);
    setTimeout(() => setMilestone(null), 2600);
  };

  // ── Vigilance break: nudge after 50 min of continuous calling ──
  const lastBreakRef = useRef<number>(Date.now());
  const [showBreak, setShowBreak] = useState(false);
  const dialStartRef = useRef<string | null>(null);
  // The number actually dialed (lead.phone, or a per-call pick from the lead
  // card) — the disposition logs against it so bad-number strikes the right entry.
  const dialedPhoneRef = useRef<string | null>(null);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const callSecRef = useRef(0);

  const lead = leads[leadIdx] ?? null;

  // The dialer embeds the current lead's deal page — hold its page-lock so an
  // aux window can't open the same deal and double-edit it mid-call.
  useEffect(() => {
    setExtraLock(lead?.crmDealId ? `/crm/deal/${lead.crmDealId}` : null);
    return () => setExtraLock(null);
  }, [lead?.crmDealId]);

  // Cycle micro-timings for the engagement dashboard: lead painted → first
  // dial (review time), call end → Next (wrap-up time). Reported on advance.
  const cycleRef = useRef<{ shownAt: number; dialAt: number | null; callEndAt: number | null }>({
    shownAt: Date.now(),
    dialAt: null,
    callEndAt: null,
  });
  useEffect(() => {
    cycleRef.current = { shownAt: Date.now(), dialAt: null, callEndAt: null };
  }, [lead?.crmDealId, lead?.dealId]); // deal id only — a primary change mid-review must not reset the clock
  const reportCycle = () => {
    const c = cycleRef.current;
    if (!c.dialAt) return; // never dialed — nothing to measure
    void fetch("/api/activity/dialer-cycle", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        crmDealId: lead?.crmDealId ?? undefined,
        viewMs: c.dialAt - c.shownAt,
        wrapMs: c.callEndAt ? Date.now() - c.callEndAt : undefined,
      }),
      keepalive: true,
    }).catch(() => {});
  };

  // Clear the previous lead's profile when the lead changes (the embedded view
  // re-emits onProfile once the new deal loads) + collapse the AI card.
  useEffect(() => {
    setLeadProfile({ profile: null, stale: false, building: false });
    setAiExpanded(false);
    setLeadDeal(null);
    setPipelineSel(null);
    setValueEdit(null);
  }, [lead?.crmDealId, lead?.dealId]);

  const refreshProfile = async () => {
    if (!lead?.crmDealId || aiRefreshing) return;
    setAiRefreshing(true);
    await fetch("/api/ai/profile", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ dealId: lead.crmDealId, manual: true }),
    }).catch(() => {});
    setAiRefreshing(false);
    setDealRefresh((k) => k + 1); // remount embedded → refetch → onProfile updates
  };

  // Manual dial: keypad popup → call. Before dialing we match the number
  // against the CRM — a found deal rides the normal disposition/logging flow;
  // an unknown number gets the "add a deal?" offer after hang-up.
  const [keypadOpen, setKeypadOpen] = useState(false);
  const [keypadNum, setKeypadNum] = useState(""); // digits only
  const [keypadBusy, setKeypadBusy] = useState(false);
  const keypadDigits = keypadNum.replace(/^1/, "");
  const keypadValid = keypadDigits.length === 10;

  // "No deal matched — add one?" flow after a manual call ends.
  const [manualDealStage, setManualDealStage] = useState<"ask" | "form" | "skip">("ask");
  const [mdName, setMdName] = useState("");
  const [mdEmail, setMdEmail] = useState("");
  const [mdTitle, setMdTitle] = useState("");
  const [mdSaving, setMdSaving] = useState(false);
  const [mdError, setMdError] = useState<string | null>(null);
  const resetMdForm = () => {
    setMdName("");
    setMdEmail("");
    setMdTitle("");
    setMdError(null);
    setManualDealStage("ask");
  };

  const keypadCall = async () => {
    if (!keypadValid || inCall || awaitingDispo || keypadBusy) return;
    setKeypadBusy(true);
    const e164 = `+1${keypadDigits}`;
    let matched: {
      name: string | null;
      crmDealId: string | null;
      pipedriveDealId: number | null;
      dealTitle: string | null;
    } | null = null;
    try {
      const r = await fetch(`/api/crm/contact-by-phone?phone=${encodeURIComponent(e164)}`);
      const d = r.ok ? await r.json() : null;
      if (d?.contact) {
        matched = {
          name: d.contact.name ?? null,
          crmDealId: d.deal?.crmDealId ?? null,
          pipedriveDealId: d.deal?.pipedriveDealId ?? null,
          dealTitle: d.deal?.title ?? null,
        };
      }
    } catch {}
    const synthetic: Lead = {
      dealId: matched?.pipedriveDealId ?? 0,
      title: matched?.dealTitle ?? `Manual dial ${e164}`,
      personName: matched?.name ?? null,
      phone: e164,
      stageName: "manual",
      hot: false,
      hotReason: null,
      crmDealId: matched?.crmDealId ?? undefined,
    };
    setLeads((prev) => [...prev.slice(0, leadIdx), synthetic, ...prev.slice(leadIdx)]);
    resetMdForm();
    setKeypadBusy(false);
    dial({ leadOverride: synthetic });
  };

  const createManualDeal = async () => {
    if (!lead?.phone || !mdName.trim() || mdSaving) return;
    setMdSaving(true);
    setMdError(null);
    try {
      const r = await fetch("/api/crm/create-deal", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          phone: lead.phone,
          name: mdName.trim(),
          email: mdEmail.trim() || undefined,
          title: mdTitle.trim() || undefined,
        }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok || d.error) throw new Error(d.error ?? `HTTP ${r.status}`);
      // Attach the new (or linked) deal to the in-flight lead so the
      // disposition that follows logs to it.
      setLeads((prev) =>
        prev.map((x, i) =>
          i === leadIdx
            ? {
                ...x,
                dealId: d.pipedriveDealId ?? 0,
                crmDealId: d.crmDealId ?? undefined,
                title: d.title ?? x.title,
                personName: mdName.trim(),
              }
            : x
        )
      );
      setManualDealStage("skip");
    } catch (e) {
      setMdError(e instanceof Error ? e.message : String(e));
    } finally {
      setMdSaving(false);
    }
  };

  // A manual dial that matched nothing in the CRM — after hang-up, offer to
  // create a deal before the disposition is taken.
  const isManualNoDeal = !!lead && lead.stageName === "manual" && !lead.dealId && !lead.crmDealId;

  const loadQueues = useCallback(async (scope: OwnerScope) => {
    const r = await fetch(`/api/dialer/queues?owner=${scope}`);
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const d = await r.json();
    setQueues(d.queues);
    return d.queues as Queue[];
  }, []);

  const loadQueue = useCallback(async (q: Queue, scope: OwnerScope, name: string) => {
    setActiveQueue(q);
    setLeads([]);
    setLeadIdx(0);
    const params = new URLSearchParams({ queueId: q.id, owner: scope });
    if (name) params.set("name", name);
    const r = await fetch(`/api/dialer/queue?${params}`);
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const d = await r.json();
    setLeads(d.leads);
    setQueueMeta({
      skippedNoPhone: d.skippedNoPhone ?? 0,
      skippedOwnership: d.skippedOwnership ?? 0,
      truncated: d.truncated ?? false,
      pool: d.pool,
    });
  }, []);

  useEffect(() => {
    (async () => {
      try {
        const qs = await loadQueues(ownerScope);
        // Deep-link from a Sprint List: ?sprint=<id> opens that list directly.
        const sprintParam =
          typeof window !== "undefined" ? new URLSearchParams(window.location.search).get("sprint") : null;
        const sprintQueue = sprintParam ? qs.find((q) => q.id === `sprint:${sprintParam}`) : null;
        const target = sprintQueue ?? qs.find((q) => q.is_primary) ?? qs[0];
        if (target) await loadQueue(target, ownerScope, "");
      } catch (e) {
        setError(String(e));
      } finally {
        setLoading(false);
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);


  const stopTimers = () => {
    if (timerRef.current) clearInterval(timerRef.current);
    if (pollRef.current) clearInterval(pollRef.current);
    timerRef.current = null;
    pollRef.current = null;
  };

  const dial = (opts?: { redial?: boolean; leadOverride?: Lead }) => {
    const l = opts?.leadOverride ?? lead;
    if (!l?.phone || inCall || (awaitingDispo && !opts?.redial) || l.callable === false) return;
    dialedPhoneRef.current = l.phone;
    setSkipPrompt(false);
    setAwaitingNext(false);
    if (opts?.redial) {
      setAwaitingDispo(false);
      setPendingDispo(null);
    }
    qualityRef.current = { sumLoss: 0, maxJitter: 0, samples: 0 };
    dialStartRef.current = new Date().toISOString();
    if (cycleRef.current.dialAt == null) cycleRef.current.dialAt = Date.now(); // first dial on this lead
    setInCall(true);
    setCallSec(0);
    callSecRef.current = 0;
    setSess((s) => ({ ...s, dials: s.dials + 1 }));
    // Record the attempt — drives the shared pool's cooldown + fairness,
    // and marks sprint items as called. Native deals have no PD dealId but
    // MUST still stamp their sprint item (else they reappear on reload).
    // Manual dials have neither and log nothing.
    if (l.dealId || (l.sprintId && l.crmDealId)) {
      void fetch("/api/dialer/attempt", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ dealId: l.dealId || undefined, sprintId: l.sprintId, crmDealId: l.crmDealId }),
      }).catch(() => {});
    }
    if (dialMethod === "browser") {
      void browserCall(l.phone);
    } else if (dialMethod === "web") {
      // Quo web (my.quo.com) has no dial deep-link, so the fastest handoff is
      // clipboard: number is copied, rep pastes into the Quo tab. Tracking is
      // unaffected — webhooks record the call wherever it's placed.
      void navigator.clipboard?.writeText(l.phone).catch(() => {});
    } else if (window.__TAURI__) {
      // Quo desktop registers as the tel: handler (same handoff the Pipedrive
      // integration uses). The companion webview blocks tel: navigation, so
      // hand it to the OS natively there.
      void window.__TAURI__.core
        .invoke("open_tel", { url: `tel:${l.phone}` })
        .catch((e) => console.error("open_tel failed", e));
    } else {
      window.location.href = `tel:${l.phone}`;
    }
    timerRef.current = setInterval(() => {
      callSecRef.current += 1;
      setCallSec(callSecRef.current);
    }, 1000);
    // Advance on the call.completed webhook.
    pollRef.current = setInterval(async () => {
      if (!dialStartRef.current || !l.phone) return;
      const r = await fetch(
        `/api/dialer/call-status?phone=${encodeURIComponent(l.phone)}&since=${dialStartRef.current}`
      ).catch(() => null);
      if (!r?.ok) return;
      const d = await r.json();
      if (d.call?.completed) hangUp();
    }, 3000);
  };

  const hangUp = () => {
    stopTimers();
    setInCall(false);
    cycleRef.current.callEndAt = Date.now();
    setKeypadOpen(false); // keypad's job is done — disposition happens in the lead card
    setAwaitingDispo(true);
  };

  /** End the call for real: companion sends Quo's ⇧⌘H end-call shortcut.
   * In web mode the call lives in the Quo browser tab — nothing to send. */
  const endCall = async () => {
    if (!inCall) return;
    if (dialMethod === "browser") {
      hangupOutbound(telnyxCallRef.current);
      setBrowserCallState(null);
    } else if (window.__TAURI__ && dialMethod !== "web") {
      await window.__TAURI__.core.invoke("end_call").catch((e) => console.error("end_call", e));
    }
    hangUp();
  };

  const sendDisposition = async (
    dispo: string,
    next: { type: string; subject: string; dueAt: string } | null,
    note: string | null
  ) => {
    const dialed = dialedPhoneRef.current ?? lead?.phone ?? null;
    if (!lead || !dialed || !dialStartRef.current) return;
    const q = qualityRef.current;
    const body = {
      dealId: lead.dealId || undefined,
      phone: dialed,
      disposition: dispo,
      dialStartedAt: dialStartRef.current,
      sprintId: lead.sprintId,
      crmDealId: lead.crmDealId,
      next,
      note,
      quality:
        q.samples > 0
          ? {
              avg_loss_pct: Number((q.sumLoss / q.samples).toFixed(2)),
              max_jitter_ms: q.maxJitter,
              samples: q.samples,
              method: dialMethod,
            }
          : null,
    };
    for (let attempt = 0; attempt < 4; attempt++) {
      const r = await fetch("/api/dialer/disposition", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...body, final: attempt === 3 }),
      }).catch(() => null);
      if (r && r.status !== 202) return;
      await new Promise((res) => setTimeout(res, 4000));
    }
  };

  // Two-step disposition: pick the outcome, then (optionally) schedule the
  // next touch in the same gesture — no separate trip to the deal page.
  const [pendingDispo, setPendingDispo] = useState<string | null>(null);
  const [nextType, setNextType] = useState("call");
  const [dispoNote, setDispoNote] = useState("");
  const [customDue, setCustomDue] = useState(""); // date part (YYYY-MM-DD)
  const [customDueTime, setCustomDueTime] = useState(""); // "" = all-day
  const [showCustomDue, setShowCustomDue] = useState(false);
  // "call me back in an hour" flow: same-day time picker + ⭐ priority flag
  // (priority = countdown banner 10min out + due-time popup, see
  // PriorityFollowupWatcher).
  const [showTodayDue, setShowTodayDue] = useState(false);
  const [todayTime, setTodayTime] = useState("");
  const [nextPriority, setNextPriority] = useState(false);
  // No-answer sub-reason (ignored vs VM full/not set).
  const [noAnswerReason, setNoAnswerReason] = useState<string | null>(null);
  // Default the next-step type to a call each time, not whatever was last used.
  const finalize = (dispo: string) => {
    setPendingDispo(dispo);
    setNextType("call");
    setNoAnswerReason(null);
    setNextPriority(false);
    setShowTodayDue(false);
    setTodayTime("");
  };

  // Quick-date follow-ups are ALL-DAY (00:00Z convention, lib/allday) — a
  // clock time only exists when the rep picked one (Today…/Custom).
  const followUpAt = (days: number): string => {
    const d = new Date();
    d.setDate(d.getDate() + days);
    const p = (n: number) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T00:00:00.000Z`;
  };

  const completeDispo = (dueAtIn: string | null) => {
    let dueAt = dueAtIn;
    const dispo = pendingDispo;
    if (!dispo) return;
    // ⭐ needs a clock time: a quick-date pick with priority checked becomes
    // 9:00 AM that day instead of all-day (all-day = no countdown possible).
    if (nextPriority && dueAt && dueAt.endsWith("T00:00:00.000Z")) {
      const [y, mo, da] = dueAt.slice(0, 10).split("-").map(Number);
      dueAt = timedIso(new Date(y, mo - 1, da, 9, 0, 0, 0));
    }

    setPendingDispo(null);
    setShowCustomDue(false);
    setCustomDue("");
    setShowTodayDue(false);
    setTodayTime("");
    setAwaitingDispo(false);
    if (dispo === "connected") setSess((s) => ({ ...s, conn: s.conn + 1, talkS: s.talkS + callSecRef.current }));
    // Confirmation calls count talk time but NOT sales connects — that
    // separation is the whole point of the disposition.
    if (dispo === "confirmation") setSess((s) => ({ ...s, talkS: s.talkS + callSecRef.current }));
    if (dispo === "vm_dropped") setSess((s) => ({ ...s, vm: s.vm + 1 }));
    const FOLLOW_UP_SUBJECT: Record<string, string> = {
      connected: "Continue conversation",
      vm_dropped: "Follow up — voicemail left",
      no_answer: "Follow up — no answer",
      callback: "Callback requested",
      bad_number: "Follow up — fix number first",
      confirmation: "Confirmation follow-up",
    };
    const reasonLabel = dispo === "no_answer" && noAnswerReason
      ? (noAnswerReason === "ignored" ? "ignored" : "VM full / not set")
      : null;
    const subject = reasonLabel ? `Follow up — no answer (${reasonLabel})` : FOLLOW_UP_SUBJECT[dispo] ?? "Follow up";
    const noteBase = dispoNote.trim();
    const note = reasonLabel ? `No answer — ${reasonLabel}${noteBase ? " · " + noteBase : ""}` : noteBase || null;
    void sendDisposition(
      dispo,
      dueAt ? { type: nextType, subject, dueAt, ...(nextPriority ? { priority: true } : {}) } : null,
      note
    );
    // Instant feedback beats accurate feedback — predict locally, let the
    // 60s server refresh true it up.
    pushReward(dispo === "connected" ? "+1 connect ✓" : "+1 dial ✓");
    setPopKey((k) => k + 1);
    if (today) {
      const newDials = today.dialsToday + 1;
      const newConn = today.connectsToday + (dispo === "connected" ? 1 : 0);
      if (dispo === "connected" && today.connectsToday === 0) celebrate("☀️ First connect of the day!");
      else if (newDials === today.goal) celebrate(`🎯 Daily goal hit — ${today.goal} dials!`);
      else if (newDials === today.bonusGoal) celebrate(`💪 BONUS goal — ${today.bonusGoal} dials!`);
      else if (today.bestDials > 0 && newDials === today.bestDials + 1) celebrate("🏆 New personal best!");
      else if (newDials % 25 === 0) celebrate(`🔥 ${newDials} dials today`);
      setToday({
        ...today,
        dialsToday: newDials,
        connectsToday: newConn,
        talkSecToday: today.talkSecToday + (dispo === "connected" ? callSecRef.current : 0),
      });
    }
    if (Date.now() - lastBreakRef.current > 50 * 60_000) setShowBreak(true);
    setDispoNote("");
    setCallSec(0);
    callSecRef.current = 0;
    resetMdForm();
    setTimeout(() => setDealRefresh((k) => k + 1), 1500); // let the webhook land
    // Fast mode jumps straight to the next dial; otherwise pause on the review
    // step so the rep can email / schedule more / edit before continuing.
    if (autoAdv) setLeadIdx((i) => i + 1);
    else {
      setNextScheduled(!!dueAt);
      setAwaitingNext(true);
    }
  };

  const advanceNext = () => {
    reportCycle();
    setAwaitingNext(false);
    setLeadIdx((i) => i + 1);
  };

  // Step back to the previous lead — reps who hit Next before finishing
  // something. Blocked mid-call; clears the disposition/next flow so the
  // prior lead shows cleanly.
  const canGoBack = leadIdx > 0 && !inCall;
  const goBack = () => {
    if (!canGoBack) return;
    setAwaitingNext(false);
    setAwaitingDispo(false);
    setPendingDispo(null);
    setSkipPrompt(false);
    setDispoNote("");
    setValueEdit(null);
    setLeadIdx((i) => Math.max(0, i - 1));
  };

  // VM drop selection lives in Settings → My profile (persisted per machine);
  // fall back to the first available recording when nothing was chosen.
  const [vmDrop, setVmDrop] = useState<VmDrop | null>(null);
  const [vmPlaying, setVmPlaying] = useState(false);
  useEffect(() => {
    try {
      const s = localStorage.getItem("vmDrop");
      if (s) {
        setVmDrop(JSON.parse(s));
        return;
      }
    } catch {}
    fetch("/api/vm-drops")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => d?.drops?.[0] && setVmDrop(d.drops[0]))
      .catch(() => {});
  }, []);

  const dropVm = async () => {
    if (!inCall) return;
    // Inside the desktop companion: play the recording into the virtual
    // audio device (BlackHole) so the voicemail hears it. In a browser
    // there's no audio path into the call — log-only.
    if (window.__TAURI__ && vmDrop?.url) {
      setVmPlaying(true);
      try {
        await window.__TAURI__.core.invoke("play_vm", { url: vmDrop.url });
      } catch (e) {
        console.error("vm playback failed", e);
      }
      setVmPlaying(false);
    }
    // End the leg ourselves once the recording has played. Previously nothing
    // hung up here — the call lingered until the far-end voicemail system
    // timed out, leaving trailing dead air on the message and billing the
    // silence.
    if (dialMethod === "browser") {
      hangupOutbound(telnyxCallRef.current);
      setBrowserCallState(null);
    }
    hangUp();
    finalize("vm_dropped");
  };

  const logSkip = (l: Lead) => {
    void fetch("/api/dialer/skip", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ dealId: l.dealId, dealTitle: l.title }),
    }).catch(() => {});
  };

  // Skip is a two-step choice: send them to the end of this session's queue
  // (you'll circle back), or drop them from the sprint list for the day.
  const [skipPrompt, setSkipPrompt] = useState(false);
  const skip = () => {
    if (inCall || awaitingDispo || !lead) return;
    setAwaitingNext(false);
    setSkipPrompt(true);
  };

  const skipToEnd = () => {
    if (!lead) return;
    logSkip(lead);
    setLeads((prev) => {
      const arr = [...prev];
      const [cur] = arr.splice(leadIdx, 1);
      if (cur) arr.push(cur);
      return arr;
    });
    setSkipPrompt(false);
  };

  const removeForDay = () => {
    if (!lead) return;
    logSkip(lead);
    if (lead.sprintId && lead.crmDealId) {
      void fetch("/api/crm/sprint-lists", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ op: "remove", sprintId: lead.sprintId, dealId: lead.crmDealId }),
      }).catch(() => {});
    }
    setLeads((prev) => prev.filter((_, i) => i !== leadIdx)); // next lead slides into this index
    setSkipPrompt(false);
  };

  // Stable per-lead key: native deals share dealId 0, so prefer the CRM uuid.
  const leadKey = (l: Lead) => l.crmDealId ?? (l.dealId ? String(l.dealId) : l.phone ?? "?");

  /** ✕ on an up-next row: drop it from this session's queue, recorded. */
  const skipUpcoming = (target: Lead) => {
    logSkip(target);
    setLeads((prev) => prev.filter((l) => l !== target));
  };

  // True while the rep is typing anywhere — inputs, selects, textareas, AND
  // contentEditable surfaces (the rich-text email composer is a DIV, which a
  // tagName check alone misses). Hotkeys must never fire mid-typing.
  const isTyping = () => {
    const el = document.activeElement as HTMLElement | null;
    return !!el && (["INPUT", "SELECT", "TEXTAREA"].includes(el.tagName) || el.isContentEditable);
  };

  // Keypad popup owns the keyboard while open (digits type into the number).
  useEffect(() => {
    if (!keypadOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (inCall) return; // in-call controls are buttons only
      if (isTyping()) return;
      if (/^[0-9]$/.test(e.key)) setKeypadNum((n) => (n.length < 11 ? n + e.key : n));
      else if (e.key === "Backspace") setKeypadNum((n) => n.slice(0, -1));
      else if (e.key === "Enter") void keypadCall();
      else if (e.key === "Escape") setKeypadOpen(false);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [keypadOpen, inCall, keypadNum, keypadBusy]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (keypadOpen) return; // keypad effect handles its own keys
      if (isTyping()) return;
      if (awaitingNext && (e.key === "Enter" || e.key === "n" || e.key === "N")) { advanceNext(); return; }
      if (e.key === "Enter" && !inCall && !awaitingDispo && !awaitingNext) dial();
      if (e.key === "Enter" && pendingDispo) completeDispo(null);
      if ((e.key === "r" || e.key === "R") && awaitingDispo && !pendingDispo) dial({ redial: true });
      if ((e.key === "v" || e.key === "V") && inCall) dropVm();
      if ((e.key === "e" || e.key === "E") && inCall) void endCall();
      if ((e.key === "s" || e.key === "S") && !inCall && !awaitingDispo) skip();
      if (e.key === "Escape" && skipPrompt) setSkipPrompt(false);
      if ((inCall || awaitingDispo) && ["1", "2", "3", "4", "5", "6"].includes(e.key)) {
        if (inCall) hangUp();
        finalize(DISPOSITIONS[Number(e.key) - 1][0]);
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inCall, awaitingDispo, pendingDispo, nextType, dispoNote, lead?.dealId, autoAdv, keypadOpen, skipPrompt, awaitingNext]);

  useEffect(() => () => stopTimers(), []);

  // Warm the NEXT lead's deal + AI profile during the review pause so advancing
  // paints instantly. Match the embed's id/pd choice so the cache key lines up.
  useEffect(() => {
    if (!awaitingNext) return;
    const next = leads[leadIdx + 1];
    if (!next || (!next.crmDealId && !(next.dealId > 0))) return;
    const usePd = next.dealId > 0;
    void prefetchDeal({ dealId: usePd ? undefined : next.crmDealId, pdDealId: usePd ? next.dealId : undefined });
    // Pre-build the StoryBrand call outline too — cache-first server-side, so
    // an unchanged deal costs nothing and the card is ready before "Next".
    if (next.crmDealId) {
      void fetch("/api/ai/script", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ dealId: next.crmDealId, kind: "call" }),
      }).catch(() => {});
    }
  }, [awaitingNext, leadIdx, leads]);

  const applyFilter = async () => {
    setLoading(true);
    setSearchResults(null);
    try {
      if (pipeline || stage || dealStatus !== "open") {
        // Ad-hoc queue from the filter builder
        setActiveQueue(null);
        const params = new URLSearchParams({ owner: ownerScope, status: dealStatus });
        if (stage) params.set("stageId", stage);
        else if (pipeline) params.set("pipelineId", pipeline);
        if (nameFilter.trim()) params.set("name", nameFilter.trim());
        const r = await fetch(`/api/dialer/queue?${params}`);
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        const d = await r.json();
        setLeads(d.leads);
        setQueueMeta({
          skippedNoPhone: d.skippedNoPhone ?? 0,
          skippedOwnership: d.skippedOwnership ?? 0,
          truncated: d.truncated ?? false,
          pool: d.pool,
        });
        setLeadIdx(0);
        const stageLabel = stage
          ? STAGES_BY_PIPE[pipeline]?.find((s) => s.id === stage)?.label
          : PIPELINES.find((p) => p.id === pipeline)?.label;
        setQueueLabel(`${stageLabel ?? "All deals"} · ${dealStatus}`);
      } else if (activeQueue) {
        await loadQueue(activeQueue, ownerScope, nameFilter.trim());
        setQueueLabel(null);
      }
      await loadQueues(ownerScope);
    } catch (e) {
      setError(String(e));
    } finally {
      setLoading(false);
    }
  };

  const runSearch = async () => {
    const term = searchTerm.trim();
    if (term.length < 2) return;
    setSearching(true);
    try {
      const r = await fetch(`/api/dialer/search?term=${encodeURIComponent(term)}`);
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const d = await r.json();
      setSearchResults(d.results);
    } catch (e) {
      setError(String(e));
    } finally {
      setSearching(false);
    }
  };

  const pickSearchResult = (l: Lead) => {
    setActiveQueue(null);
    setQueueLabel(`Search: ${l.title}`);
    setLeads([l]);
    setLeadIdx(0);
    setSearchResults(null);
  };

  if (error) return <div className="viewsub">Couldn’t load dialer: {error}</div>;

  return (
    <>
      <h2 className="viewtitle">Dial session</h2>
      <div className="viewsub">
        Queue: <b style={{ color: "var(--text-1)" }}>{queueLabel ?? activeQueue?.name ?? "—"}</b>
        {leads.length > 0 && (
          <>
            {" "}· <b style={{ color: "var(--text-1)" }}>
              Call {Math.min(leadIdx + 1, leads.length)} / {leads.length}
            </b>
            {canGoBack && (
              <button
                className="btn ghost"
                style={{ padding: "1px 9px", fontSize: 12.5, marginLeft: 8 }}
                title="Go back to the previous lead"
                onClick={goBack}
              >
                ← Back
              </button>
            )}
          </>
        )}{" "}
        · calls place in your browser · every call auto-logs to the deal
        {queueMeta && (queueMeta.skippedNoPhone > 0 || queueMeta.skippedOwnership > 0) && (
          <span style={{ color: "var(--text-3)" }}>
            {" "}· excluded: {queueMeta.skippedNoPhone > 0 ? `${queueMeta.skippedNoPhone} without phone` : ""}
            {queueMeta.skippedNoPhone > 0 && queueMeta.skippedOwnership > 0 ? ", " : ""}
            {queueMeta.skippedOwnership > 0 ? `${queueMeta.skippedOwnership} other-owner` : ""}
          </span>
        )}
        {queueMeta?.truncated && (
          <span style={{ color: "var(--warn)" }}> · ⚠ list capped at 5000 deals</span>
        )}
        {queueMeta?.pool && (
          <span style={{ color: "var(--text-3)" }}>
            {" "}· shared pool: {queueMeta.pool.eligible} eligible
            {queueMeta.pool.coolingDown > 0 && `, ${queueMeta.pool.coolingDown} cooling down (2d)`}
            {queueMeta.pool.leasedByOthers > 0 && `, ${queueMeta.pool.leasedByOthers} with another rep`}
          </span>
        )}
      </div>

      <div className="dialer-grid">
        {/* left: search + queues + filter (steps back while a call is live) */}
        <div className={`dim-panel ${inCall || awaitingDispo ? "dimmed" : ""}`}>
          <div className="panel-h">Find any deal</div>
          <div style={{ display: "flex", gap: 6, marginBottom: 6 }}>
            <input
              className="vmsel"
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && runSearch()}
              placeholder="Name, deal, email…"
            />
            <button className="btn" style={{ padding: "8px 12px" }} onClick={runSearch}>
              {searching ? "…" : "🔍"}
            </button>
          </div>
          {searchResults && (
            <div className="queue-list" style={{ marginBottom: 12 }}>
              {searchResults.length === 0 && (
                <div style={{ fontSize: 13.5, color: "var(--text-3)", padding: "4px 2px" }}>
                  No deals match.
                </div>
              )}
              {searchResults.map((r) => (
                <div
                  key={r.dealId}
                  className="queue-item"
                  style={{ opacity: r.callable === false ? 0.55 : 1 }}
                  onClick={() => pickSearchResult(r)}
                  title={r.callable === false ? "Owned by another rep — view only" : undefined}
                >
                  <span style={{ overflow: "hidden", textOverflow: "ellipsis" }}>
                    {r.title}
                    <span style={{ display: "block", fontSize: 12, color: "var(--text-3)", fontWeight: 500 }}>
                      {r.stageName} · {r.status}
                      {r.callable === false ? " · 🔒" : ""}
                    </span>
                  </span>
                </div>
              ))}
            </div>
          )}

          <div className="panel-h">Queues</div>
          <div style={{ position: "relative" }}>
            <button
              className="btn"
              style={{ width: "100%", justifyContent: "space-between", gap: 8 }}
              onClick={() => setQueuesOpen((v) => !v)}
            >
              <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                📋 {activeQueue?.name ?? "Pick a queue…"}
              </span>
              <span style={{ color: "var(--text-3)", fontSize: 13, flexShrink: 0 }}>
                {activeQueue?.count != null ? `${activeQueue.count} ` : ""}▾
              </span>
            </button>
            {queuesOpen && (
              <>
                <div style={{ position: "fixed", inset: 0, zIndex: 59 }} onClick={() => setQueuesOpen(false)} />
                <div className="dropdown-menu">
                  {queues.map((q) => (
                    <div
                      key={q.id}
                      className={`queue-item ${activeQueue?.id === q.id ? "active" : ""}`}
                      onClick={() => {
                        setQueuesOpen(false);
                        setLoading(true);
                        setQueueLabel(null);
                        setSearchResults(null);
                        loadQueue(q, ownerScope, nameFilter.trim())
                          .catch((e) => setError(String(e)))
                          .finally(() => setLoading(false));
                      }}
                    >
                      <span>
                        {q.name}
                        {q.is_primary && <span className="prim"> PRIMARY</span>}
                      </span>
                      <span className="count">{q.count ?? "…"}</span>
                    </div>
                  ))}
                </div>
              </>
            )}
          </div>

          <div className="panel-h" style={{ marginTop: 20 }}>Filter</div>
          <div className="field" style={{ marginBottom: 10 }}>
            <label>Pipeline</label>
            <select
              className="vmsel"
              value={pipeline}
              onChange={(e) => {
                setPipeline(e.target.value);
                setStage("");
              }}
            >
              {PIPELINES.map((p) => (
                <option key={p.id} value={p.id}>{p.label}</option>
              ))}
            </select>
          </div>
          <div className="field" style={{ marginBottom: 10 }}>
            <label>Stage</label>
            <select className="vmsel" value={stage} onChange={(e) => setStage(e.target.value)}>
              <option value="">Any stage</option>
              {(STAGES_BY_PIPE[pipeline] ?? []).map((s) => (
                <option key={s.id} value={s.id}>{s.label}</option>
              ))}
            </select>
          </div>
          <div className="field" style={{ marginBottom: 10 }}>
            <label>Status</label>
            <select className="vmsel" value={dealStatus} onChange={(e) => setDealStatus(e.target.value)}>
              <option value="open">Open</option>
              <option value="won">Won</option>
              <option value="lost">Lost</option>
            </select>
          </div>
          <div className="field" style={{ marginBottom: 10 }}>
            <label>Owner</label>
            <select
              value={ownerScope}
              onChange={(e) => setOwnerScope(e.target.value as OwnerScope)}
              className="vmsel"
            >
              <option value="mine">Owned by me</option>
              <option value="unassigned">No assigned rep</option>
              <option value="both">Mine + unassigned</option>
              {isAdmin && <option value="anyone">Anyone (admin)</option>}
            </select>
          </div>
          <div className="field" style={{ marginBottom: 10 }}>
            <label>Deal name includes</label>
            <input
              value={nameFilter}
              onChange={(e) => setNameFilter(e.target.value)}
              placeholder="e.g. Tacoma, Saved Build…"
            />
          </div>
          <button className="btn primary" style={{ width: "100%", justifyContent: "center" }} onClick={applyFilter}>
            Apply filter
          </button>

          {/* Up next — moved here from the right rail. */}
          <div className="panel-h" style={{ marginTop: 20 }}>Up next</div>
          <div className="upnext">
            {leads.slice(leadIdx + 1, leadIdx + 6).map((l) => (
              <div className="row" key={leadKey(l)} style={{ alignItems: "center", gap: 8 }}>
                <span className="who">{l.personName ?? l.title}</span>
                <span className="why" style={{ display: "flex", alignItems: "center", gap: 6 }}>
                  {l.hot ? "🔥 hot" : l.stageName}
                  <button
                    className="btn ghost"
                    style={{ padding: "1px 7px", fontSize: 12, lineHeight: 1.4 }}
                    title="Skip — remove from this session (recorded)"
                    onClick={() => skipUpcoming(l)}
                  >
                    ✕
                  </button>
                </span>
              </div>
            ))}
            {leads.length <= leadIdx + 1 && (
              <div className="row"><span className="why">End of queue</span></div>
            )}
          </div>
        </div>

        {/* center: lead card + full embedded deal view */}
        <div style={{ minWidth: 0 }}>
        {/* Pipeline / stage / source — horizontal, above the contact card. */}
        {lead && leadDeal && (
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center", marginBottom: 12 }}>
            <select
              className="vmsel"
              style={{ width: "auto", padding: "6px 8px", fontSize: 13 }}
              value={pipelineSel ?? leadDeal.pipeline_id ?? ""}
              onChange={(e) => setPipelineSel(e.target.value)}
              disabled={leadDeal.saving}
              title="Pipeline"
            >
              {leadDeal.pipelines.map((p) => (
                <option key={p.id} value={p.id}>{p.name}</option>
              ))}
            </select>
            <select
              className="vmsel"
              style={{ width: "auto", padding: "6px 8px", fontSize: 13 }}
              value={pipelineSel && pipelineSel !== leadDeal.pipeline_id ? "" : leadDeal.stage_id ?? ""}
              onChange={(e) => {
                if (!e.target.value) return;
                void leadDeal.update({ stageId: e.target.value });
                setPipelineSel(null);
              }}
              disabled={leadDeal.saving}
              title="Stage"
            >
              <option value="" disabled>Pick a stage…</option>
              {leadDeal.stages
                .filter((s) => s.pipeline_id === (pipelineSel ?? leadDeal.pipeline_id))
                .map((s) => (
                  <option key={s.id} value={s.id}>{s.name}</option>
                ))}
            </select>
            <select
              className="vmsel"
              style={{ width: "auto", padding: "6px 8px", fontSize: 13 }}
              value={leadDeal.source_id ?? ""}
              onChange={(e) => leadDeal.update({ sourceId: e.target.value || null })}
              disabled={leadDeal.saving}
              title="Source"
            >
              <option value="">— source —</option>
              {leadDeal.sources.map((s) => (
                <option key={s.id} value={s.id}>{s.name}</option>
              ))}
            </select>
          </div>
        )}
        <div className="card lead-card" style={{ position: "relative", marginBottom: 18 }}>
          {rewards.map((r) => (
            <span key={r.id} className="reward-float" style={{ right: 34, bottom: 96 }}>
              {r.label}
            </span>
          ))}
          {loading && <div className="viewsub">Building queue…</div>}
          {!loading && !lead && (
            <div className="viewsub">
              Queue clear — nothing left to dial here. 🎉
            </div>
          )}
          {!loading && lead && (
            <>
              <div className="lead-top">
                <div>
                  {leadDeal?.contact ? (
                    <LeadName
                      key={`n-${leadDeal.contact.id}`}
                      deal={leadDeal}
                      name={lead.personName ?? ""}
                      onSaved={(n) => setLeads((prev) => prev.map((l, i) => (i === leadIdx ? { ...l, personName: n } : l)))}
                    />
                  ) : (
                    <div className="lead-name">{lead.personName ?? lead.title}</div>
                  )}
                  <div className="lead-phone">
                    {leadDeal?.contact ? (
                      <LeadPhone
                        key={`p-${leadDeal.contact.id}`}
                        deal={leadDeal}
                        current={lead.phone}
                        canDial={!inCall && !awaitingDispo && lead.callable !== false}
                        onDialNumber={(p) => setLeads((prev) => prev.map((l, i) => (i === leadIdx ? { ...l, phone: p } : l)))}
                        onDial={(n) => dial({ leadOverride: { ...lead, phone: n } })}
                      />
                    ) : (
                      lead.phone
                    )}
                    {" "}·{" "}
                    {leadDeal ? (
                      <LeadTitle
                        key={`t-${leadDeal.record.pdId ?? "x"}`}
                        deal={leadDeal}
                        title={lead.title}
                        onSaved={(t) => setLeads((prev) => prev.map((l, i) => (i === leadIdx ? { ...l, title: t } : l)))}
                      />
                    ) : (
                      lead.title
                    )}
                  </div>
                  {leadDeal?.contact && <LeadEmail key={leadDeal.contact.id} deal={leadDeal} />}
                </div>
                <span className="chip stage">{lead.stageName}</span>
              </div>
              <div className="lead-meta">
                {lead.hot && (
                  <span className="chip" style={{ background: "rgba(201,80,46,.16)", color: "#e88a6b" }}>
                    🔥 Hot — {lead.hotReason}
                  </span>
                )}
                <span className="chip stage">Deal open</span>
                {leadDeal && (
                  <span style={{ display: "inline-flex", alignItems: "center", gap: 2, fontSize: 13.5, fontWeight: 600, color: "var(--text-2)" }} title="Deal value">
                    $
                    <input
                      className="vmsel"
                      style={{ width: 84, padding: "3px 6px", fontSize: 13.5, fontVariantNumeric: "tabular-nums" }}
                      inputMode="numeric"
                      placeholder="—"
                      value={valueEdit ?? (leadDeal.value_cents != null ? String(Math.round(leadDeal.value_cents / 100)) : "")}
                      disabled={leadDeal.saving}
                      onChange={(e) => setValueEdit(e.target.value.replace(/[^\d]/g, ""))}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" && valueEdit !== null) {
                          void leadDeal.update({ valueDollars: valueEdit === "" ? null : Number(valueEdit) });
                          setValueEdit(null);
                        }
                      }}
                      onBlur={() => {
                        if (valueEdit !== null && valueEdit !== (leadDeal.value_cents != null ? String(Math.round(leadDeal.value_cents / 100)) : "")) {
                          void leadDeal.update({ valueDollars: valueEdit === "" ? null : Number(valueEdit) });
                        }
                        setValueEdit(null);
                      }}
                    />
                  </span>
                )}
              </div>
              {/* AI buyer-profile summary — the quick read on who you're calling. */}
              {(leadProfile.profile?.summary || leadProfile.building) && (
                <div style={{ display: "flex", gap: 7, alignItems: "flex-start", margin: "10px 0 16px", fontSize: 13, lineHeight: 1.5, color: "var(--text-2)" }}>
                  <span style={{ flexShrink: 0 }}>🧠</span>
                  {leadProfile.profile?.summary ? (
                    <span>{leadProfile.profile.summary}</span>
                  ) : (
                    <span style={{ color: "var(--text-3)" }}>
                      <span className="ai-pulse" style={{ width: 7, height: 7, borderRadius: "50%", background: "var(--accent)", display: "inline-block", marginRight: 6 }} />
                      Building AI summary…
                    </span>
                  )}
                </div>
              )}
              {lead.callable === false && (
                <div className="viewsub" style={{ marginBottom: 12 }}>
                  🔒 Owned by another rep — view only.
                </div>
              )}
              <div className="dial-controls">
                <button
                  className="btn primary big"
                  onClick={() => dial()}
                  disabled={inCall || awaitingDispo || lead.callable === false}
                >
                  📞 Dial <kbd>⏎</kbd>
                </button>
                <button className="btn big" onClick={dropVm} disabled={!inCall || vmPlaying}>
                  {vmPlaying ? "🎙 Dropping…" : <>🎙 Drop VM <kbd>V</kbd></>}
                </button>
                {inCall && (
                  <button
                    className="btn big"
                    style={{ background: "var(--crit)", color: "#fff" }}
                    onClick={endCall}
                  >
                    ⏹ End call <kbd>E</kbd>
                  </button>
                )}
                {!skipPrompt && (
                  <button className="btn ghost" onClick={skip} disabled={inCall || awaitingDispo}>
                    Skip <kbd>S</kbd>
                  </button>
                )}
                {skipPrompt && (
                  <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                    <span style={{ fontSize: 13.5, color: "var(--text-2)" }}>Skip —</span>
                    <button className="btn" onClick={skipToEnd} title="Move to the end of this session; you'll circle back">
                      ↓ End of list
                    </button>
                    <button className="btn" onClick={removeForDay} title="Drop from today's sprint list">
                      ✕ Remove today
                    </button>
                    <button className="btn ghost" onClick={() => setSkipPrompt(false)}>Cancel</button>
                  </div>
                )}
                {inCall && (
                  <div className="callstate" style={{ display: "flex" }}>
                    <span className="dot" /> {fmtClock(callSec)} — in call
                    {callSec < 25 && (
                      <span style={{ marginLeft: 10, fontSize: 12, color: "var(--text-3)", fontWeight: 500 }} title="Phones with call screening (iPhone / Pixel) answer, ask who's calling, then go quiet while they listen. Say your name and why you're calling, then wait — it will ring them.">
                        🛡 Screener asking who's calling? Say your name + reason, then wait.
                      </span>
                    )}
                  </div>
                )}
              </div>
              {showBreak && !inCall && (
                <div
                  style={{
                    marginTop: 12,
                    display: "flex",
                    alignItems: "center",
                    gap: 10,
                    background: "var(--accent-2-soft)",
                    border: "1px solid rgba(196,154,108,0.35)",
                    borderRadius: 10,
                    padding: "10px 14px",
                    fontSize: 14,
                  }}
                >
                  🧘 50 minutes of calls — take 20 seconds and look at something 20 feet away.
                  <button
                    className="btn ghost"
                    style={{ marginLeft: "auto", padding: "4px 12px", fontSize: 13 }}
                    onClick={() => {
                      setShowBreak(false);
                      lastBreakRef.current = Date.now();
                    }}
                  >
                    Done ✓
                  </button>
                </div>
              )}
              {inCall && dialMethod === "browser" && browserCallState && (
                <div style={{ fontSize: 13.5, color: browserCallState.startsWith("error") ? "var(--crit)" : "var(--text-2)", marginTop: 8 }}>
                  {browserCallState === "connecting" && "🌐 Connecting…"}
                  {browserCallState.includes("another window") && (
                    <button className="btn ghost" style={{ marginLeft: 8, padding: "1px 8px", fontSize: 11.5 }} onClick={() => void takeOverPhone().catch(() => {})}>Use phone here</button>
                  )}
                  {browserCallState === "ringing" && "🌐 Ringing — in-browser call via Telnyx"}
                  {browserCallState === "active" && (
                    <>
                      🌐 Live — talking through this tab{browserStats ? ` · ${browserStats}` : ""}
                      <span style={{ display: "block", color: "var(--warn, #d9a234)", marginTop: 2 }}>
                        📼 This call is recorded — let the caller know
                      </span>
                    </>
                  )}
                  {browserCallState.startsWith("error") && `🌐 ${browserCallState}`}
                </div>
              )}
              {inCall && dialMethod === "web" && (
                <div style={{ fontSize: 13.5, color: "var(--text-2)", marginTop: 8 }}>
                  📋 Number copied — switch to the{" "}
                  <a
                    href="https://my.quo.com"
                    target="quo-web"
                    style={{ color: "var(--accent-hover)" }}
                  >
                    Quo web tab
                  </a>
                  , paste into the dialer (⌘V) and call
                </div>
              )}
              {awaitingDispo && !pendingDispo && isManualNoDeal && manualDealStage === "ask" && (
                <div className="dispo-row" style={{ display: "flex", alignItems: "center", flexWrap: "wrap" }}>
                  <span style={{ fontSize: 13.5, color: "var(--text-2)" }}>
                    No deal matches {lead.phone} — add one?
                  </span>
                  <button className="btn primary" onClick={() => setManualDealStage("form")}>
                    ➕ Add a deal
                  </button>
                  <button className="btn ghost" onClick={() => setManualDealStage("skip")}>
                    Just log the call
                  </button>
                </div>
              )}
              {awaitingDispo && !pendingDispo && isManualNoDeal && manualDealStage === "form" && (
                <div style={{ display: "grid", gap: 8, maxWidth: 440, marginTop: 10 }}>
                  <input
                    className="vmsel"
                    placeholder="Contact name (required)"
                    value={mdName}
                    onChange={(e) => setMdName(e.target.value)}
                    autoFocus
                  />
                  <input
                    className="vmsel"
                    placeholder="Email (optional)"
                    value={mdEmail}
                    onChange={(e) => setMdEmail(e.target.value)}
                  />
                  <input
                    className="vmsel"
                    placeholder={`Deal title (default: Phone Lead - ${mdName.trim() || "name"})`}
                    value={mdTitle}
                    onChange={(e) => setMdTitle(e.target.value)}
                  />
                  {mdError && <div style={{ color: "var(--crit)", fontSize: 13.5 }}>{mdError}</div>}
                  <div style={{ display: "flex", gap: 8 }}>
                    <button
                      className="btn primary"
                      disabled={!mdName.trim() || mdSaving}
                      onClick={createManualDeal}
                    >
                      {mdSaving ? "Creating…" : "Create deal"}
                    </button>
                    <button className="btn ghost" onClick={() => setManualDealStage("skip")}>
                      Skip — just log the call
                    </button>
                  </div>
                </div>
              )}
              {awaitingDispo && !pendingDispo && !(isManualNoDeal && manualDealStage !== "skip") && (
                <div className="dispo-row attn" style={{ display: "flex" }}>
                  {DISPOSITIONS.map(([key, num, label]) => (
                    <button key={key} className="btn" onClick={() => finalize(key)}>
                      {label} <kbd>{num}</kbd>
                    </button>
                  ))}
                  <button className="btn ghost" onClick={() => dial({ redial: true })} title="Call this contact again — no disposition logged yet">
                    ↺ Redial <kbd>R</kbd>
                  </button>
                </div>
              )}
              {awaitingDispo && pendingDispo && (
                <div style={{ marginTop: 10 }}>
                  {pendingDispo === "no_answer" && (
                    <div className="dispo-row" style={{ display: "flex", alignItems: "center", flexWrap: "wrap", marginBottom: 8 }}>
                      <span style={{ fontSize: 13.5, color: "var(--text-2)" }}>No answer —</span>
                      <button className={`btn ${noAnswerReason === "ignored" ? "primary" : ""}`} onClick={() => setNoAnswerReason((r) => (r === "ignored" ? null : "ignored"))}>
                        Ignored
                      </button>
                      <button className={`btn ${noAnswerReason === "vm_unavailable" ? "primary" : ""}`} onClick={() => setNoAnswerReason((r) => (r === "vm_unavailable" ? null : "vm_unavailable"))}>
                        VM full / not set
                      </button>
                    </div>
                  )}
                  <div style={{ marginBottom: 8 }}>
                    <MentionInput
                      rows={1}
                      placeholder="Add a note about this call… (@name to tag, optional)"
                      value={dispoNote}
                      onChange={setDispoNote}
                    />
                  </div>
                  <div className="dispo-row" style={{ display: "flex", alignItems: "center", flexWrap: "wrap" }}>
                    <span style={{ fontSize: 13.5, color: "var(--text-2)" }}>Next step?</span>
                    <select className="vmsel" style={{ width: "auto", padding: "6px 8px", fontSize: 13.5 }} value={nextType} onChange={(e) => setNextType(e.target.value)}>
                      <option value="call">📞 Call</option>
                      <option value="sms">💬 Text</option>
                      <option value="task">📋 Task</option>
                      <option value="email">✉️ Email</option>
                      <option value="meeting">📅 Meeting</option>
                    </select>
                    <button
                      className="btn"
                      onClick={() => {
                        if (!showTodayDue) {
                          // Default to the next quarter-hour at least 1h out.
                          const d = new Date(Date.now() + 60 * 60_000);
                          d.setMinutes(Math.ceil(d.getMinutes() / 15) * 15, 0, 0);
                          setTodayTime(`${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`);
                        }
                        setShowTodayDue((v) => !v);
                        setShowCustomDue(false);
                      }}
                    >
                      ☀️ Today…
                    </button>
                    <button className="btn" onClick={() => completeDispo(followUpAt(7))}>1 week</button>
                    <button className="btn" onClick={() => completeDispo(followUpAt(14))}>2 weeks</button>
                    <button className="btn" onClick={() => completeDispo(followUpAt(30))}>1 month</button>
                    <button className="btn" onClick={() => { setShowCustomDue((v) => !v); setShowTodayDue(false); }}>📅 Custom…</button>
                    <button className="btn ghost" onClick={() => completeDispo(null)}>
                      No follow-up <kbd>⏎</kbd>
                    </button>
                    <label style={{ display: "inline-flex", alignItems: "center", gap: 5, fontSize: 13, color: nextPriority ? "#d99a2b" : "var(--text-2)", cursor: "pointer", fontWeight: nextPriority ? 700 : 400 }} title="Countdown banner 10 min before + popup at the scheduled time">
                      <input type="checkbox" checked={nextPriority} onChange={(e) => setNextPriority(e.target.checked)} style={{ cursor: "pointer" }} />
                      ⭐ Priority
                    </label>
                  </div>
                  {showTodayDue && (
                    <div style={{ display: "flex", gap: 8, marginTop: 8, alignItems: "center", flexWrap: "wrap" }}>
                      <span style={{ fontSize: 13.5, color: "var(--text-2)" }}>Today at</span>
                      <TimeSelect value={todayTime} onChange={setTodayTime} />
                      {[1, 2, 3].map((h) => (
                        <button
                          key={h}
                          className="btn ghost"
                          style={{ padding: "6px 10px", fontSize: 13 }}
                          onClick={() => {
                            const d = new Date(Date.now() + h * 3600_000);
                            setTodayTime(`${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`);
                          }}
                        >
                          +{h}h
                        </button>
                      ))}
                      <button
                        className="btn primary"
                        style={{ padding: "7px 14px", fontSize: 14 }}
                        disabled={!todayTime}
                        onClick={() => {
                          const [h, m] = todayTime.split(":").map(Number);
                          const d = new Date();
                          d.setHours(h, m, 0, 0);
                          if (d.getTime() <= Date.now()) d.setDate(d.getDate() + 1); // past time → tomorrow
                          completeDispo(timedIso(d));
                        }}
                      >
                        Schedule{nextPriority ? " ⭐" : ""}
                      </button>
                    </div>
                  )}
                  {showCustomDue && (
                    <div style={{ display: "flex", gap: 8, marginTop: 8, alignItems: "center", flexWrap: "wrap" }}>
                      <input
                        type="date"
                        className="vmsel"
                        style={{ width: "auto" }}
                        value={customDue}
                        onChange={(e) => setCustomDue(e.target.value)}
                      />
                      <TimeSelect value={customDueTime} onChange={setCustomDueTime} allowEmpty />
                      <button
                        className="btn primary"
                        style={{ padding: "7px 14px", fontSize: 14 }}
                        disabled={!customDue}
                        onClick={() =>
                          completeDispo(
                            customDueTime
                              ? timedIso(new Date(`${customDue}T${customDueTime}:00`))
                              : `${customDue}T00:00:00.000Z`
                          )
                        }
                      >
                        Schedule
                      </button>
                    </div>
                  )}
                </div>
              )}
              {awaitingNext && (
                <div className="dispo-row attn" style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 10 }}>
                  <span style={{ fontSize: 13.5, color: "var(--text-2)" }}>
                    ✓ Logged{nextScheduled ? " · follow-up scheduled" : ""} — send an email, add another activity, or update the deal, then continue.
                  </span>
                  {canGoBack && (
                    <button className="btn ghost" style={{ marginLeft: "auto" }} onClick={goBack} title="Go back to the previous lead">
                      ← Back
                    </button>
                  )}
                  <button className="btn primary" style={{ marginLeft: canGoBack ? 0 : "auto" }} onClick={advanceNext}>
                    Next → <kbd>⏎</kbd>
                  </button>
                </div>
              )}
            </>
          )}
        </div>

        {/* Everything the CRM knows, without leaving the dialer. Improvements
            to the deal page land here automatically (same component). */}
        {!loading && lead && (lead.dealId > 0 || lead.crmDealId) && (
          <DealDetailView
            key={`${lead.crmDealId ?? lead.dealId}:${dealRefresh}`}
            pdDealId={lead.dealId > 0 ? lead.dealId : undefined}
            dealId={lead.dealId > 0 ? undefined : lead.crmDealId}
            embedded
            onProfile={handleProfile}
            onDeal={handleDeal}
            timelineHost={timelineHost}
          />
        )}
        </div>

        {/* right: session panel (steps back while a call is live) */}
        <div className={`side-panel dim-panel ${inCall || awaitingDispo ? "dimmed" : ""}`}>
          {today && (
            <div className="card">
              <div className="panel-h">Today</div>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 8 }}>
                <b style={{ fontSize: 24, fontVariantNumeric: "tabular-nums" }}>
                  {today.dialsToday}
                  <span style={{ fontSize: 13.5, color: "var(--text-3)", fontWeight: 600 }}>
                    {" "}/ {today.goal} dials · bonus {today.bonusGoal}
                  </span>
                </b>
                {today.streak > 0 && <span className="streak-chip">🔥 {today.streak}-day streak</span>}
              </div>
              {/* Bar spans to the BONUS tier; the tick marks the min goal. */}
              <div className="goalbar">
                <div
                  className={`fill ${
                    today.dialsToday >= today.bonusGoal ? "bonus" : today.dialsToday >= today.goal ? "done" : ""
                  }`}
                  style={{ width: `${Math.min(100, (100 * today.dialsToday) / today.bonusGoal)}%` }}
                />
                {today.bonusGoal > today.goal && (
                  <div className="tick" style={{ left: `${(100 * today.goal) / today.bonusGoal}%` }} />
                )}
              </div>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", marginTop: 10 }}>
                <b style={{ fontSize: 17, fontVariantNumeric: "tabular-nums" }}>
                  {Math.round(today.talkSecToday / 60)}
                  <span style={{ fontSize: 13, color: "var(--text-3)", fontWeight: 600 }}> / {today.talkGoalMin}m talk</span>
                </b>
              </div>
              <div className="goalbar">
                <div
                  className={`fill ${today.talkSecToday >= today.talkGoalMin * 60 ? "done" : ""}`}
                  style={{ width: `${Math.min(100, (100 * today.talkSecToday) / (today.talkGoalMin * 60))}%` }}
                />
              </div>
              <div className="momentum-sub">
                <span>{today.connectsToday} connects</span>
                <span title={today.bestDay ?? undefined}>
                  {today.bestDials > 0
                    ? today.dialsToday > today.bestDials
                      ? "🏆 new best!"
                      : `best day: ${today.bestDials}`
                    : ""}
                </span>
              </div>
            </div>
          )}
          <div className="card">
            <div className="panel-h">This session</div>
            <div className="session-stats">
              <div className="sstat"><div key={`d${popKey}`} className={`n ${popKey ? "pop" : ""}`}>{sess.dials}</div><div className="l">Dials</div></div>
              <div className="sstat"><div key={`c${popKey}`} className={`n ${popKey ? "pop" : ""}`}>{sess.conn}</div><div className="l">Connected</div></div>
              <div className="sstat"><div className="n">{sess.vm}</div><div className="l">VMs</div></div>
              <div className="sstat"><div className="n">{Math.round(sess.talkS / 60)}m</div><div className="l">Talk time</div></div>
            </div>
            <div
              className={`toggle ${autoAdv ? "on" : ""}`}
              style={{ marginTop: 14 }}
              onClick={() => setAutoAdv((v) => !v)}
            >
              <span className="tk" /> Auto-advance (skip review step)
            </div>
          </div>
          <div className="card" style={{ padding: "12px 16px" }}>
            <div style={{ fontSize: 13.5, color: "var(--text-3)", display: "flex", justifyContent: "space-between", gap: 8, alignItems: "center" }}>
              <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                🎙 VM drop: <b style={{ color: "var(--text-2)" }}>{vmDrop?.name ?? "none"}</b>
              </span>
              <Link href="/settings/profile" style={{ color: "var(--accent-2)", flexShrink: 0 }}>
                change
              </Link>
            </div>
          </div>
          {/* Timeline portals in here (from the embedded deal view) — above the
              buyer profile so recent activity needs no scrolling. */}
          <div ref={setTimelineHost} />
          {/* AI confidence + archetypes (was Up next). Tags & attributes reveal
              on expand. */}
          {lead && (lead.dealId > 0 || lead.crmDealId) && (() => {
            const p = leadProfile.profile;
            const band = p?.next_action?.data_sufficiency?.band;
            const conf = p?.overall_confidence;
            const attrs = Object.entries(p?.attributes ?? {}).filter(([, v]) => v?.value && !/^unknown/i.test(String(v.value))).slice(0, 16);
            const tags = p?.tags ?? [];
            return (
              <div className="card">
                <div className="panel-h" style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  🧠 Buyer profile
                  {band && (
                    <span className="chip stage" style={{ background: BAND_COLOR[band] ?? "var(--text-3)", color: "#fff", borderColor: "transparent", fontSize: 11 }}>{band}</span>
                  )}
                  {conf != null && <span style={{ fontSize: 11.5, color: "var(--text-3)" }}>{Math.round(conf * 100)}%</span>}
                  <button className="btn ghost" style={{ marginLeft: "auto", padding: "2px 9px", fontSize: 12 }} disabled={aiRefreshing} onClick={refreshProfile} title="Rebuild the buyer profile">
                    {aiRefreshing ? "…" : "↻"}
                  </button>
                </div>
                {!p && (
                  <div style={{ fontSize: 12.5, color: "var(--text-3)" }}>
                    {leadProfile.building || aiRefreshing ? (
                      <><span className="ai-pulse" style={{ width: 7, height: 7, borderRadius: "50%", background: "var(--accent)", display: "inline-block", marginRight: 6 }} />Analyzing…</>
                    ) : "No profile yet."}
                  </div>
                )}
                {p && (
                  <>
                    <div>
                      {(p.archetypes ?? []).slice(0, 4).map((a) => (
                        <div key={a.key} style={{ marginBottom: 6 }} title={(a.evidence ?? []).join(" · ")}>
                          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", fontSize: 12.5, marginBottom: 2 }}>
                            <span style={{ fontWeight: 600 }}>
                              {a.name}{" "}
                              <button title="Not a fit — the AI won't use this archetype again" onClick={() => correctProfile("archetype_wrong", a.key)} style={{ border: "none", background: "none", color: "var(--text-3)", cursor: "pointer", fontSize: 11, padding: "0 2px", lineHeight: 1 }}>✕</button>
                            </span>
                            <span style={{ color: "var(--text-3)", fontVariantNumeric: "tabular-nums" }}>{Math.round(a.pct)}%</span>
                          </div>
                          <div style={{ height: 6, borderRadius: 3, background: "var(--border-soft)", overflow: "hidden" }}>
                            <div style={{ width: `${Math.min(a.pct, 100)}%`, height: "100%", background: "var(--accent)", borderRadius: 3 }} />
                          </div>
                        </div>
                      ))}
                    </div>
                    {(tags.length > 0 || attrs.length > 0) && (
                      <button className="btn ghost" style={{ padding: "3px 8px", fontSize: 12, marginTop: 4 }} onClick={() => setAiExpanded((v) => !v)}>
                        {aiExpanded ? "▾" : "▸"} Tags &amp; attributes
                      </button>
                    )}
                    {aiExpanded && (
                      <div style={{ marginTop: 8 }}>
                        {tags.length > 0 && (
                          <div style={{ display: "flex", flexWrap: "wrap", gap: 5, marginBottom: attrs.length ? 8 : 0 }}>
                            {tags.map((t) => (
                              <span key={t} className="chip stage" style={{ background: "var(--accent-2-soft)", color: "var(--text-1)", fontSize: 12, display: "inline-flex", alignItems: "center", gap: 3 }}>
                                #{t}
                                <button title="Wrong — never re-add this tag" onClick={() => correctProfile("tag_remove", t)} style={{ border: "none", background: "none", color: "var(--text-3)", cursor: "pointer", fontSize: 11, padding: 0, lineHeight: 1 }}>✕</button>
                              </span>
                            ))}
                          </div>
                        )}
                        <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                          {attrs.map(([k, v]) => (
                            <span key={k} title={`${(v.confidence ?? 0) * 100 | 0}% confident${(v.evidence ?? []).length ? " · " + (v.evidence ?? []).join(" · ") : ""}`} className="chip stage" style={{ opacity: 0.5 + Math.min(v.confidence ?? 0.5, 1) * 0.5, display: "inline-flex", alignItems: "center", gap: 3 }}>
                              {humanize(k)}: <strong style={{ marginLeft: 3 }}>{v.value}</strong>
                              <button title="Wrong — the AI won't assert this attribute again" onClick={() => correctProfile("attribute_clear", k)} style={{ border: "none", background: "none", color: "var(--text-3)", cursor: "pointer", fontSize: 11, padding: 0, lineHeight: 1 }}>✕</button>
                            </span>
                          ))}
                        </div>
                      </div>
                    )}
                    <div style={{ marginTop: 8 }}>
                      {!aiNoteOpen ? (
                        <button className="btn ghost" style={{ padding: "3px 9px", fontSize: 12 }} onClick={() => setAiNoteOpen(true)}>
                          ✎ Tell the AI
                        </button>
                      ) : (
                        <div style={{ display: "flex", gap: 5, alignItems: "center" }}>
                          <input
                            className="vmsel"
                            style={{ flex: 1, fontSize: 12, padding: "5px 8px" }}
                            placeholder="Correct something…"
                            value={aiNoteText}
                            autoFocus
                            onChange={(e) => setAiNoteText(e.target.value)}
                            onKeyDown={(e) => e.key === "Enter" && void sendAiNote()}
                          />
                          <button className="btn primary" style={{ padding: "4px 10px", fontSize: 12 }} disabled={!aiNoteText.trim() || aiNoteBusy} onClick={() => void sendAiNote()}>
                            {aiNoteBusy ? "…" : "Teach"}
                          </button>
                          <button className="btn ghost" style={{ padding: "4px 8px", fontSize: 12 }} onClick={() => { setAiNoteOpen(false); setAiNoteText(""); }}>✕</button>
                        </div>
                      )}
                    </div>
                  </>
                )}
              </div>
            );
          })()}

          {/* Record — moved here from the embedded deal, below Buyer profile. */}
          {lead && leadDeal && (
            <div className="card">
              <div className="panel-h">Record</div>
              <div style={{ fontSize: 13, color: "var(--text-3)", lineHeight: 1.8 }}>
                Created {fmtWhen(leadDeal.record.created)}<br />
                Stage changed {fmtWhen(leadDeal.record.stageChanged)}<br />
                Last activity {fmtWhen(leadDeal.record.lastActivity)}<br />
                Pipedrive #{leadDeal.record.pdId ?? "—"}
              </div>
            </div>
          )}
        </div>
      </div>

      <div className="viewsub" style={{ marginTop: 18, display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
        <span>
          Keyboard: <kbd>⏎</kbd> dial · <kbd>E</kbd> call ended · <kbd>V</kbd> VM left ·{" "}
          <kbd>1–6</kbd> disposition · <kbd>⏎</kbd>/<kbd>N</kbd> next · <kbd>S</kbd> skip ·{" "}
          {typeof window !== "undefined" && window.__TAURI__
            ? "🖥 companion mode — VM drops play into the call"
            : "🌐 browser mode — VM drops log only (use the desktop app for audio)"}
        </span>
        <button
          className="btn ghost"
          style={{ padding: "4px 12px", fontSize: 13.5 }}
          onClick={() => {
            setKeypadNum("");
            setKeypadOpen(true);
          }}
          disabled={inCall || awaitingDispo}
          title={awaitingDispo ? "Finish the current disposition first" : undefined}
        >
          ⌨️ Manual dial
        </button>
        <span style={{ marginLeft: "auto", display: "flex", alignItems: "center", gap: 6 }}>
          Call via
          <select
            className="vmsel"
            style={{ width: "auto", padding: "4px 8px", fontSize: 13.5 }}
            value={dialMethod}
            onChange={(e) => pickDialMethod(e.target.value as "desktop" | "web")}
          >
            <option value="desktop">Quo desktop app</option>
            <option value="web">Quo web (copies number)</option>
            <option value="browser">In-app call (Telnyx pilot)</option>
          </select>
          {dialMethod === "web" && (
            <button
              className="btn ghost"
              style={{ padding: "4px 10px", fontSize: 13.5 }}
              onClick={() => window.open("https://my.quo.com", "quo-web")}
            >
              Open Quo web ↗
            </button>
          )}
          {dialMethod === "browser" && (
            <span
              style={{
                fontSize: 12.5,
                color: telnyxConn === "ready" ? "var(--ok, #0ca30c)" : telnyxConn.startsWith("error") ? "var(--crit)" : "var(--text-3)",
              }}
              title="Inbound calls ring here only while this shows ready"
            >
              {telnyxConn === "ready" ? "🟢 ready — inbound rings here" : `⚪ ${telnyxConn}`}
              {telnyxConn === "phone active in another window" && (
                <button className="btn ghost" style={{ marginLeft: 8, padding: "1px 8px", fontSize: 11.5 }} title="No other window open? Take the phone here." onClick={() => void takeOverPhone().catch(() => {})}>
                  Use phone here
                </button>
              )}
            </span>
          )}
        </span>
      </div>

      {milestone && (
        <>
          <div className="milestone-banner">{milestone}</div>
          <ConfettiBurst key={burstKey} />
        </>
      )}

      {keypadOpen && (
        <div
          style={{
            position: "fixed",
            inset: 0,
            zIndex: 900,
            background: "rgba(0,0,0,0.55)",
            display: "grid",
            placeItems: "center",
          }}
          onClick={() => {
            if (!inCall) setKeypadOpen(false);
          }}
        >
          <div
            style={{
              background: "var(--surface-1)",
              border: "1px solid var(--border-soft)",
              borderRadius: 16,
              padding: "20px 24px 24px",
              width: 300,
              boxShadow: "0 18px 60px rgba(0,0,0,0.6)",
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div style={{ display: "flex", alignItems: "center", marginBottom: 10 }}>
              <b style={{ fontSize: 14.5 }}>⌨️ Manual dial</b>
              {!inCall && (
                <button
                  className="btn ghost"
                  style={{ marginLeft: "auto", padding: "2px 9px", fontSize: 14 }}
                  onClick={() => setKeypadOpen(false)}
                >
                  ✕
                </button>
              )}
            </div>
            <div
              style={{
                fontSize: 22,
                fontWeight: 700,
                fontVariantNumeric: "tabular-nums",
                textAlign: "center",
                minHeight: 32,
                marginBottom: 12,
                color: keypadDigits ? "var(--text-1)" : "var(--text-3)",
              }}
            >
              {fmtDialed(keypadNum) || "Enter a number"}
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 8, marginBottom: 14 }}>
              {["1", "2", "3", "4", "5", "6", "7", "8", "9", "", "0", "⌫"].map((k, i) =>
                k === "" ? (
                  <span key={i} />
                ) : (
                  <button
                    key={i}
                    className="btn"
                    style={{ padding: "13px 0", fontSize: 17, justifyContent: "center" }}
                    disabled={inCall}
                    onClick={() =>
                      k === "⌫"
                        ? setKeypadNum((n) => n.slice(0, -1))
                        : setKeypadNum((n) => (n.length < 11 ? n + k : n))
                    }
                  >
                    {k}
                  </button>
                )
              )}
            </div>
            {!inCall ? (
              <button
                className="btn primary"
                style={{ width: "100%", justifyContent: "center", padding: "11px 0", fontSize: 15 }}
                disabled={!keypadValid || keypadBusy}
                onClick={keypadCall}
              >
                {keypadBusy ? "Checking CRM…" : "📞 Call"}
              </button>
            ) : (
              <>
                <div className="callstate" style={{ display: "flex", justifyContent: "center", marginBottom: 10 }}>
                  <span className="dot" /> {fmtClock(callSec)}
                  {dialMethod === "browser" && browserCallState ? ` · ${browserCallState}` : ""}
                </div>
                <button
                  className="btn"
                  style={{
                    width: "100%",
                    justifyContent: "center",
                    padding: "11px 0",
                    fontSize: 15,
                    background: "var(--crit)",
                    color: "#fff",
                  }}
                  onClick={endCall}
                >
                  ⏹ End call
                </button>
              </>
            )}
          </div>
        </div>
      )}
    </>
  );
}

/** Sub-second confetti under the milestone banner; hidden for reduced-motion. */
function ConfettiBurst() {
  const colors = ["#d95b31", "#c49a6c", "#4cc44c", "#fab219"];
  const pieces = Array.from({ length: 16 }, (_, i) => ({
    cx: (Math.random() * 2 - 1) * 150,
    cy: 40 + Math.random() * 130,
    cr: (Math.random() * 2 - 1) * 280,
    color: colors[i % colors.length],
  }));
  return (
    <div style={{ position: "fixed", top: 40, left: "50%", zIndex: 799, pointerEvents: "none" }}>
      {pieces.map((p, i) => (
        <span
          key={i}
          className="confetti"
          style={{
            background: p.color,
            ["--cx" as string]: `${p.cx}px`,
            ["--cy" as string]: `${p.cy}px`,
            ["--cr" as string]: `${p.cr}deg`,
          } as React.CSSProperties}
        />
      ))}
    </div>
  );
}
