"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { fillPlaceholders } from "@/lib/placeholders";
import { useTextsLive } from "./textsLive";

interface Msg {
  id: string;
  direction: "incoming" | "outgoing" | null;
  status: string | null;
  body: string | null;
  media?: string[] | null;
  at: string;
  rep: string | null;
  ourNumber: string | null;
}

const EMOJI = [
  "👍", "🙏", "🎉", "😀", "😂", "😅", "🤝", "👋", "💪", "🔥",
  "❤️", "⭐", "✅", "📞", "📅", "🚙", "🏔", "🏕", "⛺", "🌲",
  "🛻", "🗺", "☀️", "❄️", "🌊", "🐕", "👀", "🤔", "😎", "🫡",
];

interface Macro {
  id: string;
  name: string;
  channel: string;
  body: string;
}
interface Asset { id: string; kind: "url" | "media"; name: string; url: string; mime_type?: string | null }
interface Scheduled { id: string; body: string | null; media: string[] | null; sendAt: string; status?: string; error?: string | null; mine: boolean }

// ── "Their time" helpers (tz_offset = hours from UTC; Mountain when unknown).
const hoursMs = (h: number) => h * 3_600_000;
function theirClock(tzOffset: number | null | undefined, atMs = Date.now()) {
  const d = new Date(atMs + hoursMs(tzOffset ?? -7));
  return { h: d.getUTCHours(), m: d.getUTCMinutes(), dow: d.getUTCDay(), y: d.getUTCFullYear(), mo: d.getUTCMonth(), day: d.getUTCDate() };
}
/** Epoch ms for `hour`:00 in the customer's local time, `dayShift` days from their today. */
function atTheirHour(tzOffset: number | null | undefined, hour: number, dayShift: number) {
  const c = theirClock(tzOffset);
  return Date.UTC(c.y, c.mo, c.day + dayShift) + hoursMs(hour) - hoursMs(tzOffset ?? -7);
}
const clock12 = (h: number, m: number) => `${((h + 11) % 12) + 1}:${String(m).padStart(2, "0")}${h < 12 ? "am" : "pm"}`;
function fmtSched(iso: string) {
  const d = new Date(iso), now = new Date();
  const sameDay = d.toDateString() === now.toDateString();
  const tomorrow = new Date(now.getTime() + 86_400_000).toDateString() === d.toDateString();
  const t = d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  return sameDay ? `today ${t}` : tomorrow ? `tomorrow ${t}` : `${d.toLocaleDateString([], { weekday: "short", month: "short", day: "numeric" })} ${t}`;
}
/** Minutes from the start of the customer's unanswered run to this reply (null when the previous message was ours). */
function replyMinutes(msgs: Msg[], k: number): number | null {
  if (msgs[k].direction !== "outgoing" || k === 0 || msgs[k - 1].direction !== "incoming") return null;
  let j = k - 1;
  while (j > 0 && msgs[j - 1].direction === "incoming") j--;
  const mins = (Date.parse(msgs[k].at) - Date.parse(msgs[j].at)) / 60_000;
  return mins >= 0 && mins < 7 * 1440 ? mins : null;
}
const fmtMins = (m: number) => (m < 1 ? "<1m" : m < 60 ? `${Math.round(m)}m` : m < 1440 ? `${Math.round(m / 60)}h` : `${Math.round(m / 1440)}d`);

function fmtWhen(iso: string) {
  const d = new Date(iso);
  const today = new Date();
  if (d.toDateString() === today.toDateString())
    return d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  return d.toLocaleDateString([], { month: "short", day: "numeric" });
}

/**
 * One text conversation — Messenger-style. Used three ways:
 *   dock window (bottom of any page), the standalone popout (/texts/chat,
 *   dual-screen), and hidden-while-minimized (keeps polling for unread).
 */
export function ChatWindow({
  phone,
  name,
  dealId,
  standalone,
  hidden,
  onNewIncoming,
  header,
  quickLinks,
  embedded,
  tzOffset,
  onComposeGrow,
}: {
  phone: string;
  name?: string | null;
  dealId?: string | null;
  standalone?: boolean;
  hidden?: boolean; // minimized in the dock: mounted (polling) but not shown
  onNewIncoming?: (incomingCount: number) => void;
  header?: React.ReactNode; // dock injects its minimize/popout/close buttons
  quickLinks?: { booking?: string | null; savedBuilds?: string[]; quote?: string | null } | null; // for /book /build /quote
  embedded?: boolean; // Texts workspace centre pane (not the dock): polls faster, listens for pushed drafts
  tzOffset?: number | null; // customer's UTC offset (hours) for "their time" scheduling + the late-night nudge
  onComposeGrow?: (extraPx: number) => void; // dock: how much taller than one line the compose box is (window grows to match)
}) {
  const [messages, setMessages] = useState<Msg[] | null>(null);
  const [compose, setCompose] = useState("");
  const [slashHint, setSlashHint] = useState<string | null>(null);

  // Drafts pushed while open (suggested replies, slash results) — dock sessions
  // via the store, workspace windows via the listener.
  useEffect(() => {
    let unsub: (() => void) | null = null;
    import("./chatDockStore").then(({ subscribeChats, consumeDraft, subscribeDrafts }) => {
      const a = subscribeChats(() => { const d = consumeDraft(phone); if (d) setCompose(d); });
      const b = subscribeDrafts((p, d) => { if (p === phone) setCompose(d); });
      unsub = () => { a(); b(); };
    });
    return () => { unsub?.(); };
  }, [phone]);

  // Slash commands: /book /build /quote /macro <name> — expanded on space or Enter.
  const expandSlash = (text: string): string | null => {
    const m = text.match(/(^|\s)\/(book|build|quote|macro)(?:\s+([^\s]+))?$/i);
    if (!m) return null;
    const cmd = m[2].toLowerCase();
    let repl: string | null = null;
    if (cmd === "book") repl = quickLinks?.booking ?? null;
    else if (cmd === "build") repl = quickLinks?.savedBuilds?.[0] ?? null;
    else if (cmd === "quote") repl = quickLinks?.quote ?? null;
    else if (cmd === "macro" && m[3]) { const mac = macros.find((x) => x.name.toLowerCase().startsWith(m[3].toLowerCase())); repl = mac?.body ?? null; }
    if (!repl) { setSlashHint(cmd === "macro" ? "No macro by that name" : `No ${cmd} link for this conversation`); setTimeout(() => setSlashHint(null), 2500); return null; }
    return text.slice(0, m.index! + m[1].length) + repl;
  };

  // Pre-filled AI draft (openChat({draft}) — e.g. Scripts & drafts "Use in
  // text chat"). Consumed once; never overwrites text the rep already typed.
  useEffect(() => {
    import("./chatDockStore").then(({ consumeDraft }) => {
      const d = consumeDraft(phone);
      if (d) setCompose((cur) => (cur ? cur : d));
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phone, hidden]);
  const [sending, setSending] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [macros, setMacros] = useState<Macro[]>([]);
  const [emojiOpen, setEmojiOpen] = useState(false);
  const [attached, setAttached] = useState<{ url: string; preview: string }[]>([]);
  const [uploading, setUploading] = useState(false);
  const [optedOutPrompt, setOptedOutPrompt] = useState(false);
  const [scheduled, setScheduled] = useState<Scheduled[]>([]);
  const [schedOpen, setSchedOpen] = useState(false);
  const [customAt, setCustomAt] = useState("");
  const [assets, setAssets] = useState<Asset[]>([]);
  const [libOpen, setLibOpen] = useState(false);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const composeRef = useRef<HTMLTextAreaElement | null>(null);
  // Auto-grow the compose box with WRAPPED height (not just explicit
  // newlines) — long texts were scrolling out of a one-line box. Covers
  // typing, macro inserts, and the post-send reset alike.
  // Cap: workspace pane 140px; pop-out half the window; dock = as tall as the
  // screen allows (the window grows with it until its top reaches the top of
  // the main window — then the box scrolls).
  useEffect(() => {
    const el = composeRef.current;
    if (!el) return;
    const BASE = 36, DOCK_H = 430, MARGIN = 16;
    const cap = embedded ? 140 : standalone ? Math.max(140, Math.round(window.innerHeight * 0.5)) : Math.max(140, BASE + Math.max(0, window.innerHeight - MARGIN - DOCK_H));
    el.style.height = "auto";
    const h = Math.min(el.scrollHeight, cap);
    el.style.height = `${h}px`;
    onComposeGrow?.(Math.max(0, h - BASE));
  });

  const load = useCallback(
    () =>
      fetch(`/api/texts/thread?phone=${encodeURIComponent(phone)}`)
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => { if (d) { setMessages(d.messages); setScheduled(d.scheduled ?? []); } })
        .catch(() => {}),
    [phone]
  );

  // Realtime doorbell: refetch when THIS conversation changes (or on a
  // (re)join / tab-visible sync). The poll below is only a safety net while live.
  const live = useTextsLive((p) => { if (!p.phone || p.phone === phone) void load(); });
  useEffect(() => {
    setMessages(null);
    void load();
    const iv = setInterval(() => {
      if (typeof document !== "undefined" && document.hidden) return;
      void load();
    }, live ? 60_000 : embedded ? 4_000 : 8_000);
    return () => clearInterval(iv);
  }, [load, embedded, live]);

  // Surface inbound count so a minimized tab can badge unread.
  const incomingCount = (messages ?? []).filter((m) => m.direction === "incoming").length;
  useEffect(() => {
    if (messages !== null) onNewIncoming?.(incomingCount);
  }, [incomingCount, messages, onNewIncoming]);

  // Viewing the conversation marks it read (clears the Texts-page dot) —
  // on load, on each new inbound while visible, and when un-minimized.
  const loaded = messages !== null;
  useEffect(() => {
    if (hidden || !loaded) return;
    fetch("/api/texts", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ phone }),
    }).catch(() => {});
  }, [hidden, loaded, incomingCount, phone]);

  // Texting macros (channel sms/any) — compact picker.
  useEffect(() => {
    fetch("/api/crm/comm-library")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => { if (d) { setMacros(((d.myMacros ?? []) as Macro[]).filter((m) => m.channel === "sms" || m.channel === "any")); setAssets((d.assets ?? []) as Asset[]); } })
      .catch(() => {});
  }, []);

  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages?.length, hidden]);

  const send = async (opts?: { force?: boolean; optInRequest?: boolean }) => {
    const body = compose.trim();
    if ((!body && attached.length === 0 && !opts?.optInRequest) || sending) return;
    setSending(true);
    setErr(null);
    try {
      const r = await fetch("/api/texts/send", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          to: phone,
          body: opts?.optInRequest ? "" : body,
          crmDealId: dealId ?? undefined,
          mediaUrls: opts?.optInRequest ? undefined : attached.map((a) => a.url),
          force: opts?.force || undefined,
          optInRequest: opts?.optInRequest || undefined,
        }),
      });
      const d = await r.json().catch(() => ({}));
      if (r.status === 409 && d.optedOut) {
        // This contact texted STOP — the rep chooses: opt-in request, force, cancel.
        setOptedOutPrompt(true);
        return;
      }
      if (!r.ok || d.error) throw new Error(d.error ?? `HTTP ${r.status}`);
      setOptedOutPrompt(false);
      if (!opts?.optInRequest) {
        setCompose("");
        setAttached([]);
      }
      setMessages((prev) => [...(prev ?? []), d.message]);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setSending(false);
    }
  };

  // Send later: the row waits in sms_scheduled; the 5-minute cron delivers it from the rep's line.
  const scheduleSend = async (atMs: number) => {
    const body = compose.trim();
    if ((!body && attached.length === 0) || sending) return;
    setSending(true);
    setErr(null);
    try {
      const r = await fetch("/api/texts/schedule", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ to: phone, body, crmDealId: dealId ?? undefined, mediaUrls: attached.map((a) => a.url), sendAt: new Date(atMs).toISOString() }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok || d.error) throw new Error(d.error ?? `HTTP ${r.status}`);
      setScheduled((prev) => [...prev, d.scheduled].sort((a, b) => a.sendAt.localeCompare(b.sendAt)));
      setCompose(""); setAttached([]); setSchedOpen(false); setCustomAt("");
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setSending(false);
    }
  };
  const cancelScheduled = async (id: string) => {
    setScheduled((prev) => prev.filter((x) => x.id !== id));
    await fetch("/api/texts/schedule", { method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id }) }).catch(() => {});
  };
  const their = theirClock(tzOffset);
  const lateForThem = tzOffset != null && (their.h >= 20 || their.h < 8);
  const nextMondayShift = ((8 - their.dow) % 7) || 7;

  const attachImage = async (file: File) => {
    if (!file.type.startsWith("image/")) return;
    setUploading(true);
    setErr(null);
    try {
      const dataBase64 = await new Promise<string>((resolve, reject) => {
        const fr = new FileReader();
        fr.onload = () => resolve(String(fr.result).split(",")[1] ?? "");
        fr.onerror = () => reject(new Error("read failed"));
        fr.readAsDataURL(file);
      });
      const r = await fetch("/api/texts/upload-media", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mimeType: file.type, dataBase64 }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok || d.error) throw new Error(d.error ?? `HTTP ${r.status}`);
      setAttached((prev) => [...prev, { url: d.url, preview: URL.createObjectURL(file) }]);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setUploading(false);
    }
  };

  const applyMacro = (id: string) => {
    const m = macros.find((x) => x.id === id);
    if (!m) return;
    setCompose(fillPlaceholders(m.body, { name: name ?? null }));
  };

  if (hidden) return null;

  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        overflow: "hidden",
        ...(standalone
          ? { position: "fixed", inset: 0, background: "var(--surface-1)" }
          : { height: "100%" }),
      }}
    >
      {header}
      <div
        ref={scrollRef}
        style={{ flex: 1, overflowY: "auto", padding: 12, display: "flex", flexDirection: "column", gap: 7 }}
        onDragOver={(e) => { if (e.dataTransfer.types.includes("Files")) e.preventDefault(); }}
        onDrop={(e) => { const f = e.dataTransfer.files?.[0]; if (f) { e.preventDefault(); void attachImage(f); } }}
      >
        {messages === null && <div style={{ fontSize: 13, color: "var(--text-3)" }}>Loading…</div>}
        {messages !== null && messages.length === 0 && (
          <div style={{ fontSize: 13, color: "var(--text-3)" }}>No messages yet — say hello 👋</div>
        )}
        {(messages ?? []).map((m, k) => (
          <div
            key={m.id}
            className={`msg ${m.direction === "outgoing" ? "out" : "in"}`}
            style={{
              alignSelf: m.direction === "outgoing" ? "flex-end" : "flex-start",
              maxWidth: "80%",
              background: m.direction === "outgoing" ? "var(--accent-soft)" : "var(--surface-2)",
              border: "1px solid var(--border-soft)",
              borderRadius: 11,
              padding: "6px 10px",
            }}
          >
            {(m.media ?? []).map((u, i) => (
              <a key={i} href={u} target="_blank" rel="noreferrer">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={u} alt="attachment" style={{ maxWidth: "100%", borderRadius: 8, marginBottom: m.body ? 4 : 0, display: "block" }} />
              </a>
            ))}
            {(m.body || !(m.media ?? []).length) && (
              <div style={{ fontSize: 13.5, whiteSpace: "pre-wrap", wordBreak: "break-word" }}>{m.body ?? "(no text)"}</div>
            )}
            <div style={{ fontSize: 10.5, color: "var(--text-3)", marginTop: 2, textAlign: m.direction === "outgoing" ? "right" : "left" }}>
              {m.direction === "outgoing" && m.rep ? `${m.rep} · ` : ""}
              {fmtWhen(m.at)}
              {(() => { const rm = replyMinutes(messages ?? [], k); return rm == null ? null : <span title="Time from their text to this reply" style={{ opacity: 0.85 }}> · replied in {fmtMins(rm)}</span>; })()}
              {m.direction === "outgoing" && m.status === "failed" && <span style={{ color: "var(--crit)" }}> · failed</span>}
            </div>
          </div>
        ))}
        {scheduled.map((s) => (
          <div key={s.id} className={`msg out sched${s.status === "failed" ? " failed" : ""}`} style={{ alignSelf: "flex-end", maxWidth: "80%", borderRadius: 11, padding: "6px 10px", border: "1px dashed var(--border-soft)", opacity: 0.85 }}>
            {(s.media ?? []).map((u, i) => (
              // eslint-disable-next-line @next/next/no-img-element
              <img key={i} src={u} alt="" style={{ maxWidth: "100%", borderRadius: 8, marginBottom: s.body ? 4 : 0, display: "block" }} />
            ))}
            {s.body && <div style={{ fontSize: 13.5, whiteSpace: "pre-wrap", wordBreak: "break-word" }}>{s.body}</div>}
            <div style={{ fontSize: 10.5, marginTop: 3, textAlign: "right", display: "flex", gap: 8, justifyContent: "flex-end", alignItems: "center" }}>
              {s.status === "failed"
                ? <span style={{ color: "var(--crit)" }}>⚠ didn't send{s.error ? ` — ${s.error.slice(0, 80)}` : ""}</span>
                : <span>⏰ sending {fmtSched(s.sendAt)}</span>}
              {s.mine && s.status !== "failed" && <button onClick={() => void cancelScheduled(s.id)} style={{ border: 0, background: "none", color: "inherit", textDecoration: "underline", cursor: "pointer", fontSize: 10.5, padding: 0 }}>cancel</button>}
            </div>
          </div>
        ))}
      </div>
      <div className="composer" style={{ padding: 8, borderTop: "1px solid var(--border-soft)", position: "relative" }}>
        {optedOutPrompt && (
          <div style={{ background: "var(--surface-2)", border: "1px solid var(--border-soft)", borderRadius: 10, padding: "10px 12px", marginBottom: 8 }}>
            <div style={{ fontSize: 12.5, color: "var(--crit)", fontWeight: 700, marginBottom: 6 }}>
              🛑 This contact opted out of texts
            </div>
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              <button className="btn" style={{ fontSize: 12.5, justifyContent: "flex-start" }} disabled={sending} onClick={() => void send({ optInRequest: true })} title="Sends the standard opt-in invitation — your message stays in the box for after they opt back in">
                📨 Send opt-in request
              </button>
              <button className="btn" style={{ fontSize: 12.5, justifyContent: "flex-start" }} disabled={sending} onClick={() => void send({ force: true })} title="Send anyway — for an active existing conversation">
                ⚠️ Force send (existing conversation)
              </button>
              <button className="btn ghost" style={{ fontSize: 12.5, justifyContent: "flex-start" }} onClick={() => setOptedOutPrompt(false)}>
                Cancel
              </button>
            </div>
          </div>
        )}
        {err && <div style={{ color: "var(--crit)", fontSize: 12.5, marginBottom: 5 }}>{err}</div>}
        {attached.length > 0 && (
          <div style={{ display: "flex", gap: 6, marginBottom: 6, flexWrap: "wrap" }}>
            {attached.map((a, i) => (
              <span key={i} style={{ position: "relative", display: "inline-block" }}>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={a.preview} alt="" style={{ width: 46, height: 46, objectFit: "cover", borderRadius: 8, border: "1px solid var(--border-soft)" }} />
                <button
                  onClick={() => setAttached((prev) => prev.filter((_, j) => j !== i))}
                  style={{ position: "absolute", top: -6, right: -6, width: 17, height: 17, borderRadius: "50%", border: "none", background: "var(--crit)", color: "#fff", fontSize: 10, lineHeight: 1, cursor: "pointer" }}
                >
                  ✕
                </button>
              </span>
            ))}
          </div>
        )}
        {emojiOpen && (
          <div style={{ position: "absolute", bottom: "100%", left: 8, right: 8, background: "var(--surface-1)", border: "1px solid var(--border-soft)", borderRadius: 10, padding: 8, display: "grid", gridTemplateColumns: "repeat(10, 1fr)", gap: 2, boxShadow: "0 -4px 18px rgba(0,0,0,0.3)", zIndex: 5 }}>
            {EMOJI.map((e) => (
              <button
                key={e}
                onClick={() => { setCompose((c) => c + e); setEmojiOpen(false); }}
                style={{ border: "none", background: "none", fontSize: 17, cursor: "pointer", padding: 2, borderRadius: 6 }}
              >
                {e}
              </button>
            ))}
          </div>
        )}
        {libOpen && (
          <div className="cw-pop" style={{ position: "absolute", bottom: "100%", left: 8, right: 8, background: "var(--surface-1)", border: "1px solid var(--border-soft)", borderRadius: 10, padding: 8, boxShadow: "0 -4px 18px rgba(0,0,0,0.3)", zIndex: 5, maxHeight: 260, overflowY: "auto" }}>
            <div style={{ fontSize: 11.5, color: "var(--text-3)", fontWeight: 650, marginBottom: 6 }}>Asset library</div>
            {assets.length === 0 && <div style={{ fontSize: 12.5, color: "var(--text-3)" }}>Nothing in the library yet — add photos and links under Macros &amp; assets.</div>}
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(64px, 1fr))", gap: 6 }}>
              {assets.filter((a) => a.kind === "media" && (a.mime_type ?? "image/").startsWith("image/")).map((a) => (
                <button key={a.id} title={`Attach ${a.name}`} onClick={() => { setAttached((prev) => [...prev, { url: a.url, preview: a.url }]); setLibOpen(false); }} style={{ border: "1px solid var(--border-soft)", borderRadius: 8, padding: 0, background: "none", cursor: "pointer", overflow: "hidden", aspectRatio: "1 / 1" }}>
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={a.url} alt={a.name} style={{ width: "100%", height: "100%", objectFit: "cover", display: "block" }} />
                </button>
              ))}
            </div>
            {assets.some((a) => a.kind === "url") && (
              <div style={{ display: "flex", flexWrap: "wrap", gap: 4, marginTop: 8 }}>
                {assets.filter((a) => a.kind === "url").map((a) => (
                  <button key={a.id} className="btn ghost" style={{ padding: "3px 8px", fontSize: 12 }} title={a.url} onClick={() => { setCompose((c) => (c ? `${c.trimEnd()} ${a.url}` : a.url)); setLibOpen(false); }}>🔗 {a.name}</button>
                ))}
              </div>
            )}
          </div>
        )}
        {schedOpen && (
          <div className="cw-pop" style={{ position: "absolute", bottom: "100%", right: 8, width: 250, background: "var(--surface-1)", border: "1px solid var(--border-soft)", borderRadius: 10, padding: 8, boxShadow: "0 -4px 18px rgba(0,0,0,0.3)", zIndex: 5, display: "grid", gap: 4 }}>
            <div style={{ fontSize: 11.5, color: "var(--text-3)", fontWeight: 650, marginBottom: 2 }}>Send later {tzOffset != null ? `· it's ${clock12(their.h, their.m)} for them` : "· times in Mountain"}</div>
            <button className="btn ghost" style={{ justifyContent: "flex-start", fontSize: 12.5 }} disabled={sending} onClick={() => void scheduleSend(Date.now() + hoursMs(1))}>In 1 hour</button>
            <button className="btn ghost" style={{ justifyContent: "flex-start", fontSize: 12.5 }} disabled={sending} onClick={() => void scheduleSend(atTheirHour(tzOffset, 9, 1))}>Tomorrow 9:00am their time</button>
            <button className="btn ghost" style={{ justifyContent: "flex-start", fontSize: 12.5 }} disabled={sending} onClick={() => void scheduleSend(atTheirHour(tzOffset, 9, nextMondayShift))}>Monday 9:00am their time</button>
            <div style={{ display: "flex", gap: 4, marginTop: 2 }}>
              <input className="vmsel" type="datetime-local" value={customAt} onChange={(e) => setCustomAt(e.target.value)} style={{ flex: 1, fontSize: 12 }} />
              <button className="btn" style={{ padding: "4px 10px", fontSize: 12.5 }} disabled={sending || !customAt || Date.parse(customAt) <= Date.now()} onClick={() => void scheduleSend(Date.parse(customAt))}>Set</button>
            </div>
            <div style={{ fontSize: 11, color: "var(--text-3)" }}>Custom times are in your clock. Delivered within 5 minutes of the time.</div>
          </div>
        )}
        {lateForThem && compose.trim() && !schedOpen && (
          <div style={{ fontSize: 11.5, color: "var(--text-3)", marginBottom: 4 }}>🌙 It's {clock12(their.h, their.m)} where they are — <button onClick={() => setSchedOpen(true)} style={{ border: 0, background: "none", color: "var(--accent)", cursor: "pointer", padding: 0, font: "inherit" }}>send tomorrow morning?</button></div>
        )}
        {slashHint && <div style={{ fontSize: 12, color: "var(--warn)", marginBottom: 4 }}>{slashHint}</div>}
        {/* Workspace pane: one row (wide). Dock / pop-out: the box gets its own full-width row, tools + send below it. */}
        <div style={{ display: "flex", flexDirection: embedded ? "row" : "column", gap: 6, alignItems: embedded ? "flex-end" : "stretch" }}>
          {!embedded && (
          <textarea
            ref={composeRef}
            className="vmsel"
            style={{ flex: 1, resize: "none", minHeight: 36, maxHeight: 140, overflowY: "auto", fontFamily: "inherit", fontSize: 13.5 }}
            rows={1}
            placeholder="Type a message…"
            value={compose}
            onChange={(e) => {
              const v = e.target.value;
              if (v.endsWith(" ")) { const x = expandSlash(v.trimEnd()); if (x !== null) { setCompose(x + " "); return; } }
              setCompose(v);
            }}
            onPaste={(e) => {
              const f = Array.from(e.clipboardData?.files ?? []).find((x) => x.type.startsWith("image/"));
              if (f) { e.preventDefault(); void attachImage(f); }
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                const x = expandSlash(compose.trimEnd());
                if (x !== null) { setCompose(x); return; }
                void send();
              }
            }}
          />
          )}
          <div style={{ display: "flex", gap: 6, alignItems: "flex-end", flex: embedded ? 1 : undefined }}>
          {macros.length > 0 && (
            <select
              className="vmsel"
              style={{ width: 34, padding: "8px 4px", fontSize: 13, flexShrink: 0 }}
              value=""
              title="Insert a text macro"
              onChange={(e) => e.target.value && applyMacro(e.target.value)}
            >
              <option value="">📋</option>
              {macros.map((m) => (
                <option key={m.id} value={m.id}>{m.name}</option>
              ))}
            </select>
          )}
          <button
            className="btn ghost"
            style={{ padding: "7px 7px", fontSize: 14, flexShrink: 0 }}
            title="Emoji"
            onClick={() => setEmojiOpen((v) => !v)}
          >
            😀
          </button>
          <button
            className="btn ghost"
            style={{ padding: "7px 7px", fontSize: 14, flexShrink: 0 }}
            title="Attach a photo (MMS)"
            disabled={uploading}
            onClick={() => fileRef.current?.click()}
          >
            {uploading ? "…" : "🖼"}
          </button>
          <input
            ref={fileRef}
            type="file"
            accept="image/*"
            style={{ display: "none" }}
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void attachImage(f);
              e.target.value = "";
            }}
          />
          {assets.length > 0 && (
            <button className="btn ghost" style={{ padding: "7px 7px", fontSize: 14, flexShrink: 0 }} title="Pick from the asset library (photos, spec sheets, links)" onClick={() => { setLibOpen((v) => !v); setSchedOpen(false); setEmojiOpen(false); }}>🗂</button>
          )}
          {!embedded && <span style={{ flex: 1 }} />}
          {embedded && (
          <textarea
            ref={composeRef}
            className="vmsel"
            style={{ flex: 1, resize: "none", minHeight: 36, maxHeight: 140, overflowY: "auto", fontFamily: "inherit", fontSize: 13.5 }}
            rows={1}
            placeholder="Type a message…"
            value={compose}
            onChange={(e) => {
              const v = e.target.value;
              if (v.endsWith(" ")) { const x = expandSlash(v.trimEnd()); if (x !== null) { setCompose(x + " "); return; } }
              setCompose(v);
            }}
            onPaste={(e) => {
              const f = Array.from(e.clipboardData?.files ?? []).find((x) => x.type.startsWith("image/"));
              if (f) { e.preventDefault(); void attachImage(f); }
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                const x = expandSlash(compose.trimEnd());
                if (x !== null) { setCompose(x); return; }
                void send();
              }
            }}
          />
          )}

          <button
            className={`btn ghost${schedOpen ? " active" : ""}`}
            style={{ padding: "7px 7px", fontSize: 14, flexShrink: 0 }}
            title="Send later"
            disabled={(!compose.trim() && attached.length === 0) || sending || uploading}
            onClick={() => { setSchedOpen((v) => !v); setLibOpen(false); setEmojiOpen(false); }}
          >
            ⏰
          </button>
          <button
            className="btn primary"
            style={{ padding: "8px 13px", fontSize: 13.5 }}
            disabled={(!compose.trim() && attached.length === 0) || sending || uploading}
            onClick={() => void send()}
          >
            {sending ? "…" : "➤"}
          </button>
          </div>
        </div>
      </div>
    </div>
  );
}
