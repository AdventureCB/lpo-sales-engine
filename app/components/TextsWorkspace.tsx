"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { ChatWindow } from "./ChatWindow";
import { useRoster } from "./useRoster";
import { setDraft, pinChat } from "./chatDockStore";
import { newOutboundCall } from "./phoneClient";
import { NavIcon } from "./NavIcon";
import { useTextsLive } from "./textsLive";

/**
 * Texts workspace (Kyle 12/5): three panes — conversations, the open thread,
 * and a context rail (who, deal, tasks, last call, campaign, quote, AI read).
 *   - Threads grouped: Needs reply (they wrote last, with age) → Waiting on them → Quiet
 *   - Snooze / Done / ⭐; keyboard j/k/Enter/e/s
 *   - AI assist: summary, intent, three one-tap replies in the rep's voice
 *   - Slash commands in the composer: /book /build /quote /macro <name>
 * Near-realtime: list refreshes every 5s (cheap), the open thread every 4s.
 */

interface Thread {
  phone: string; lastAt: string; lastBody: string | null; lastDirection: string | null; awaitingReply: boolean; unread: boolean;
  done: boolean; doneAt: string | null; favorite: boolean; lastInboundAt: string | null; snoozedUntil?: string | null;
  count: number; contactName: string | null; crmDealId: string | null; dealTitle: string | null;
  promised?: boolean; campaignReply?: boolean; aiTemperature?: string | null; ownerVersion?: string | null;
}
const ownerChip = (v: string | null | undefined) => (v ? <span className="tx-chip owner" title="Camper owner (Demo Finder data)">🚙 {v === "both" ? "V1+V2" : v.toUpperCase()} owner</span> : null);
type Filt = "" | "unanswered1h" | "campaign" | "hot";
interface Ctx {
  contact: { id: string; name: string | null; first?: string | null; dnc: boolean; smsConsent: string | null; tzOffset?: number | null; email?: string | null } | null;
  deal: { id: string; title: string; status: string; value: number | null; truck: string | null; stage: string | null; source: string | null; owner: string | null; createdAt: string } | null;
  tasks?: { id: string; type: string; subject: string; dueAt: string }[];
  lastCall?: { at: string; direction: string; seconds: number | null; kind: string | null } | null;
  lastCallSummary?: string | null;
  campaign?: { name: string; step: number; nextAt: string | null } | null;
  quote?: { quote_number: string | null; ops_stage: string | null; total_cents: number | null; subtotal_cents: number | null; link: string | null; paid_cents: number } | null;
  profile?: { summary: string | null; nextAction: string | null; tags: string[] | null } | null;
  links?: { booking: string; savedBuilds: string[]; ownerFirst: string } | null;
  owner?: { name: string | null; version: string | null; order: string | null; orderAt: string | null; city: string | null; state: string | null } | null;
}
interface Assist { summary: string | null; intent: string | null; temperature: string; replies: string[] }

const ago = (iso: string) => {
  const m = Math.round((Date.now() - Date.parse(iso)) / 60000);
  if (m < 1) return "now"; if (m < 60) return `${m}m`; const h = Math.round(m / 60); if (h < 24) return `${h}h`; return `${Math.round(h / 24)}d`;
};
const when = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "—");
const usd = (c: number | null | undefined) => (c == null ? "—" : `$${Math.round(c / 100).toLocaleString()}`);
const initials = (n: string | null, phone: string) => (n ? n.split(/\s+/).map((w) => w[0]).join("").slice(0, 2).toUpperCase() : phone.slice(-2));
const hue = (s: string) => { let h = 0; for (const c of s) h = (h * 31 + c.charCodeAt(0)) % 360; return h; };

export function TextsWorkspace({ isAdmin }: { isAdmin: boolean }) {
  const [threads, setThreads] = useState<Thread[] | null>(null);
  const [search, setSearch] = useState("");
  const [tab, setTab] = useState<"inbox" | "fav" | "done" | "all">("inbox");
  const [open, setOpen] = useState<string | null>(null);
  const [ctx, setCtx] = useState<Ctx | null>(null);
  const [assist, setAssist] = useState<Assist | null>(null);
  const [assistBusy, setAssistBusy] = useState(false);
  const [newNum, setNewNum] = useState("");
  const [showNew, setShowNew] = useState(false);
  const roster = useRoster();
  const [repSel, setRepSel] = useState<string>(() => { try { return sessionStorage.getItem("textsRep") ?? ""; } catch { return ""; } });
  const [filt, setFilt] = useState<Filt>("");
  type SortBy = "wait" | "newest" | "oldest" | "name";
  const [sortBy, setSortBy] = useState<SortBy>(() => { try { return (localStorage.getItem("textsSort") as SortBy) || "wait"; } catch { return "wait"; } });
  const pickSort = (v: SortBy) => { setSortBy(v); try { localStorage.setItem("textsSort", v); } catch {} };
  const listRef = useRef<HTMLDivElement>(null);

  const loadThreads = useCallback(() =>
    fetch(`/api/texts${isAdmin && repSel ? `?rep=${encodeURIComponent(repSel)}` : ""}`).then((r) => (r.ok ? r.json() : null)).then((d) => d && setThreads(d.threads)).catch(() => {}),
  [isAdmin, repSel]);
  // Realtime doorbell (00201): any text/scheduled change refetches the list; the poll is a safety net (60s live, 5s otherwise).
  const live = useTextsLive(() => void loadThreads());
  useEffect(() => { void loadThreads(); const iv = setInterval(() => { if (!document.hidden) void loadThreads(); }, live ? 60_000 : 5_000); return () => clearInterval(iv); }, [loadThreads, live]);

  // Context + AI read for the open thread.
  useEffect(() => {
    setCtx(null); setAssist(null);
    if (!open) return;
    const t = threads?.find((x) => x.phone === open);
    fetch(`/api/texts/context?phone=${encodeURIComponent(open)}${t?.crmDealId ? `&deal=${t.crmDealId}` : ""}`).then((r) => (r.ok ? r.json() : null)).then((d) => d && setCtx(d)).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  const runAssist = useCallback(async () => {
    if (!open) return;
    setAssistBusy(true);
    const t = threads?.find((x) => x.phone === open);
    const r = await fetch("/api/ai/text-assist", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ phone: open, dealId: t?.crmDealId ?? ctx?.deal?.id ?? null }) }).then((x) => x.json()).catch(() => null);
    setAssistBusy(false);
    if (r && !r.error) setAssist(r);
  }, [open, threads, ctx?.deal?.id]);
  // Auto-run when the open thread needs a reply (the moment it's most useful).
  useEffect(() => {
    const t = threads?.find((x) => x.phone === open);
    if (open && t?.awaitingReply && !assist && !assistBusy) void runAssist();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, ctx]);

  const post = (phone: string, body: Record<string, unknown>) => fetch("/api/texts", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ phone, ...body }) }).catch(() => {});
  const patch = (phone: string, p: Partial<Thread>) => setThreads((prev) => prev?.map((x) => (x.phone === phone ? { ...x, ...p } : x)) ?? prev);
  const setDone = (t: Thread, done: boolean) => { patch(t.phone, { done, unread: done ? false : t.unread }); void post(t.phone, { done, lastAt: t.lastAt }); };
  const setFav = (t: Thread, favorite: boolean) => { patch(t.phone, { favorite }); void post(t.phone, { favorite }); };
  const snooze = (t: Thread, hours: number | null) => { const until = hours ? new Date(Date.now() + hours * 3_600_000).toISOString() : null; patch(t.phone, { snoozedUntil: until }); void post(t.phone, { snoozeUntil: until }); };

  const q = search.trim().toLowerCase();
  const all = threads ?? [];
  const visible = all
    .filter((t) => (tab === "inbox" ? !t.done : tab === "done" ? t.done : tab === "fav" ? t.favorite : true))
    .filter((t) => !q || t.phone.includes(q) || (t.contactName ?? "").toLowerCase().includes(q) || (t.lastBody ?? "").toLowerCase().includes(q) || (t.dealTitle ?? "").toLowerCase().includes(q));
  const now = Date.now();
  const isSnoozed = (t: Thread) => !!t.snoozedUntil && Date.parse(t.snoozedUntil) > now;
  const isHot = (t: Thread) => t.aiTemperature === "hot" || t.aiTemperature === "warm";
  // Admin lenses (12/5): unanswered over an hour, replies to campaign texts, AI-read hot/warm.
  const lensed = visible.filter((t) =>
    filt === "unanswered1h" ? t.awaitingReply && now - Date.parse(t.lastAt) > 3_600_000
    : filt === "campaign" ? !!t.campaignReply
    : filt === "hot" ? isHot(t)
    : true);
  // Sort (Kyle 12/7): "wait" = the triage default (longest-unreplied first, waiting-on-them newest first);
  // the others apply one order to every section.
  const byName = (a: Thread, b: Thread) => (a.contactName ?? a.phone).localeCompare(b.contactName ?? b.phone);
  const order = (list: Thread[], waitDefault: "asc" | "desc") => {
    const l = [...list];
    if (sortBy === "newest") return l.sort((a, b) => b.lastAt.localeCompare(a.lastAt));
    if (sortBy === "oldest") return l.sort((a, b) => a.lastAt.localeCompare(b.lastAt));
    if (sortBy === "name") return l.sort(byName);
    return waitDefault === "asc" ? l.sort((a, b) => a.lastAt.localeCompare(b.lastAt)) : l.sort((a, b) => b.lastAt.localeCompare(a.lastAt));
  };
  const needs = order(lensed.filter((t) => t.awaitingReply && !isSnoozed(t)), "asc"); // longest wait first
  const promised = order(lensed.filter((t) => !t.awaitingReply && !!t.promised && !isSnoozed(t)), "asc");
  const waiting = order(lensed.filter((t) => !t.awaitingReply && !t.promised && !isSnoozed(t)), "desc");
  const snoozed = sortBy === "wait" ? lensed.filter(isSnoozed).sort((a, b) => (a.snoozedUntil ?? "").localeCompare(b.snoozedUntil ?? "")) : order(lensed.filter(isSnoozed), "desc");
  const sections: { key: string; title: string; items: Thread[]; hint?: string }[] = tab === "inbox"
    ? [{ key: "needs", title: "Needs reply", items: needs, hint: "they wrote last" }, { key: "promised", title: "You promised", items: promised, hint: "your last text was a commitment, 24h+ ago" }, { key: "waiting", title: "Waiting on them", items: waiting }, { key: "snoozed", title: "Snoozed", items: snoozed }]
    : [{ key: tab, title: tab === "fav" ? "Favorites" : tab === "done" ? "Done" : "All", items: order(lensed, "desc") }];
  const flat = useMemo(() => sections.flatMap((s) => s.items), [sections]);
  const current = all.find((t) => t.phone === open) ?? null;

  // Keyboard: j/k move, Enter open, e done, s star, z snooze 4h — only when not typing.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tgt = e.target as HTMLElement | null;
      if (tgt && (tgt.tagName === "INPUT" || tgt.tagName === "TEXTAREA" || tgt.isContentEditable)) return;
      if (!flat.length) return;
      const i = flat.findIndex((t) => t.phone === open);
      if (e.key === "j") setOpen(flat[Math.min(flat.length - 1, i + 1)].phone);
      else if (e.key === "k") setOpen(flat[Math.max(0, i - 1)].phone);
      else if (e.key === "e" && current) setDone(current, !current.done);
      else if (e.key === "s" && current) setFav(current, !current.favorite);
      else if (e.key === "z" && current) snooze(current, 4);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [flat, open, current]);

  const openThread = (t: Thread) => { setOpen(t.phone); patch(t.phone, { unread: false }); };
  const startNew = () => { const d = newNum.replace(/[^\d]/g, "").replace(/^1/, ""); if (d.length !== 10) return; setShowNew(false); setNewNum(""); setOpen(`+1${d}`); };

  return (
    <div className="tx-workspace">
      {/* ── Left: conversations ── */}
      <aside className="tx-list">
        <div className="tx-list-head">
          <div className="tx-search">
            <NavIcon name="search" size={14} />
            <input placeholder="Search name, number, text…" value={search} onChange={(e) => setSearch(e.target.value)} />
          </div>
          <button className="btn" style={{ padding: "6px 10px" }} title="New text" onClick={() => setShowNew((v) => !v)}>+</button>
        </div>
        {showNew && (
          <div style={{ display: "flex", gap: 6, padding: "0 10px 8px" }}>
            <input className="vmsel" placeholder="Phone number…" value={newNum} autoFocus onChange={(e) => setNewNum(e.target.value)} onKeyDown={(e) => e.key === "Enter" && startNew()} />
            <button className="btn primary" style={{ padding: "6px 12px" }} disabled={newNum.replace(/[^\d]/g, "").replace(/^1/, "").length !== 10} onClick={startNew}>Start</button>
          </div>
        )}
        <div className="tx-tabs">
          {([["inbox", `Inbox${needs.length ? ` · ${needs.length}` : ""}`], ["fav", "⭐"], ["done", "Done"], ["all", "All"]] as const).map(([k, l]) => (
            <button key={k} className={tab === k ? "active" : ""} onClick={() => setTab(k)}>{l}</button>
          ))}
          <select className="vmsel" style={{ width: "auto", marginLeft: "auto", padding: "3px 24px 3px 8px", fontSize: 12.5 }} value={sortBy} onChange={(e) => pickSort(e.target.value as SortBy)} title="Sort conversations">
            <option value="wait">Longest waiting first</option>
            <option value="newest">Newest first</option>
            <option value="oldest">Oldest first</option>
            <option value="name">Name A–Z</option>
          </select>
          {isAdmin && (
            <select className="vmsel" style={{ width: "auto", padding: "3px 24px 3px 8px", fontSize: 12.5 }} value={repSel} onChange={(e) => { setRepSel(e.target.value); setThreads(null); try { sessionStorage.setItem("textsRep", e.target.value); } catch {} }} title="Whose line">
              <option value="">All reps</option>
              {roster.active.filter((r) => r.email).map((r) => <option key={r.id} value={r.email!}>{r.name}</option>)}
            </select>
          )}
        </div>
        {isAdmin && (
          <div className="tx-filters">
            {([["", "All"], ["unanswered1h", "⏳ Unanswered >1h"], ["campaign", "📣 Campaign replies"], ["hot", "🔥 Hot"]] as const).map(([k, l]) => (
              <button key={k} className={filt === k ? "active" : ""} onClick={() => setFilt(k)}>{l}</button>
            ))}
          </div>
        )}
        <div className="tx-threads" ref={listRef}>
          {threads === null && <div className="viewsub" style={{ padding: 12 }}>Loading…</div>}
          {threads !== null && flat.length === 0 && <div className="viewsub" style={{ padding: 12 }}>{tab === "inbox" ? "Inbox zero. Nice." : "Nothing here."}</div>}
          {sections.map((s) => s.items.length > 0 && (
            <div key={s.key}>
              <div className="tx-section">{s.title} <span>{s.items.length}</span>{s.hint && <em>{s.hint}</em>}</div>
              {s.items.map((t) => (
                <div key={t.phone} className={`tx-thread${open === t.phone ? " open" : ""}${t.awaitingReply ? " needs" : ""}`} onClick={() => openThread(t)}>
                  <div className="tx-avatar" style={{ background: `hsl(${hue(t.phone)} 45% 32%)` }}>{initials(t.contactName, t.phone)}</div>
                  <div className="tx-main">
                    <div className="tx-row1">
                      <b>{t.unread && <span className="tx-dot" />}{t.contactName ?? t.phone}</b>
                      <span className="tx-time">{t.awaitingReply && s.key === "needs" ? <span className="tx-wait">{ago(t.lastAt)} waiting</span> : ago(t.lastAt)}</span>
                    </div>
                    <div className="tx-row2">
                      <span className="tx-preview">{t.lastDirection === "outgoing" ? <span className="tx-you">You: </span> : null}{t.lastBody ?? "(photo)"}</span>
                    </div>
                    <div className="tx-row3">
                      {ownerChip(t.ownerVersion)}
                      {t.dealTitle && <span className="tx-chip">{t.dealTitle.slice(0, 28)}</span>}
                      {t.favorite && <span className="tx-chip gold">★</span>}
                      {t.promised && s.key !== "promised" && <span className="tx-chip warn" title="Your last text sounds like a promise and nothing has gone out since">📌 promised</span>}
                      {s.key === "promised" && <span className="tx-chip warn">📌 {ago(t.lastAt)} ago</span>}
                      {t.campaignReply && <span className="tx-chip" title="Replied to a campaign text">📣</span>}
                      {t.aiTemperature === "hot" && <span className="tx-chip hot" title="AI read: hot">🔥</span>}
                      {t.aiTemperature === "warm" && <span className="tx-chip hot" title="AI read: warm">♨</span>}
                      {t.aiTemperature === "cold" && <span className="tx-chip" title="AI read: cold">🧊</span>}
                      {isSnoozed(t) && <span className="tx-chip">zz until {when(t.snoozedUntil)}</span>}
                      {t.done && <span className="tx-chip">done</span>}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          ))}
        </div>
        <div className="tx-keys">j/k move · Enter open · e done · s star · z snooze 4h <span className={`tx-live${live ? " on" : ""}`} title={live ? "Live: new texts appear instantly" : "Reconnecting — refreshing every few seconds meanwhile"}>● {live ? "live" : "polling"}</span></div>
      </aside>

      {/* ── Centre: the conversation ── */}
      <section className="tx-chat">
        {!open ? (
          <div className="tx-empty">
            <NavIcon name="message" size={28} />
            <div>Pick a conversation</div>
            <small>{needs.length ? `${needs.length} waiting on a reply` : "Nobody is waiting on you right now"}</small>
          </div>
        ) : (
          <ChatWindow
            key={open}
            phone={open}
            name={current?.contactName ?? ctx?.contact?.name ?? null}
            dealId={current?.crmDealId ?? ctx?.deal?.id ?? null}
            embedded
            tzOffset={ctx?.contact?.tzOffset ?? null}
            quickLinks={{ booking: ctx?.links?.booking ?? null, savedBuilds: ctx?.links?.savedBuilds ?? [], quote: ctx?.quote?.link ?? null }}
            header={
              <div className="tx-chat-head">
                <div className="tx-avatar lg" style={{ background: `hsl(${hue(open)} 45% 32%)` }}>{initials(current?.contactName ?? ctx?.contact?.name ?? null, open)}</div>
                <div style={{ minWidth: 0 }}>
                  <div className="tx-chat-name">{current?.contactName ?? ctx?.contact?.name ?? open}</div>
                  <div className="tx-chat-sub">{open}{current?.ownerVersion || ctx?.owner ? ` · 🚙 ${(current?.ownerVersion ?? ctx?.owner?.version ?? "").toUpperCase()} owner${ctx?.owner?.order ? ` ${ctx.owner.order}` : ""}` : ""}{ctx?.contact?.tzOffset != null ? ` · ${new Date().toLocaleTimeString([], { hour: "numeric", minute: "2-digit", timeZone: undefined })} your time` : ""}{ctx?.deal?.stage ? ` · ${ctx.deal.stage}` : ""}</div>
                </div>
                <div className="tx-chat-actions">
                  {current && <button className="btn ghost" onClick={() => setFav(current, !current.favorite)} title="Favorite">{current.favorite ? "★" : "☆"}</button>}
                  {current && (
                    <select className="vmsel" style={{ width: "auto", padding: "5px 26px 5px 8px", fontSize: 12.5 }} value="" onChange={(e) => { const v = e.target.value; if (v) snooze(current, v === "clear" ? null : Number(v)); }} title="Snooze">
                      <option value="">Snooze…</option><option value="1">1 hour</option><option value="4">4 hours</option><option value="24">Tomorrow</option><option value="72">3 days</option>{isSnoozed(current) && <option value="clear">Unsnooze</option>}
                    </select>
                  )}
                  {current && <button className={`btn ${current.done ? "ghost" : ""}`} onClick={() => setDone(current, !current.done)}>{current.done ? "Reopen" : "✓ Done"}</button>}
                  <button className="btn ghost" title="Call them on the softphone" onClick={() => void newOutboundCall(open).catch(() => {})}>📞 Call</button>
                  <button
                    className="btn ghost"
                    title="Keep this thread open as a tab at the bottom of every page while you work elsewhere"
                    onClick={() => pinChat({ phone: open, name: current?.contactName ?? ctx?.contact?.name ?? null, dealId: current?.crmDealId ?? ctx?.deal?.id ?? null })}
                  >
                    + Tab
                  </button>
                </div>
              </div>
            }
          />
        )}
        {open && (
          <div className="tx-assist">
            <div className="tx-assist-head">
              <span>Suggested replies</span>
              {assist?.temperature && assist.temperature !== "unknown" && <span className={`tx-temp ${assist.temperature}`}>{assist.temperature}</span>}
              <button className="btn ghost" style={{ marginLeft: "auto", padding: "3px 9px", fontSize: 12 }} disabled={assistBusy} onClick={() => void runAssist()}>{assistBusy ? "Thinking…" : assist ? "↻ Refresh" : "Suggest"}</button>
            </div>
            {assist?.intent && <div className="tx-intent">They&apos;re {assist.intent}</div>}
            <div className="tx-replies">
              {(assist?.replies ?? []).map((r, i) => (
                <button key={i} className="tx-reply" onClick={() => setDraft(open, r)} title="Put this in the composer (you can edit before sending)">{r}</button>
              ))}
              {!assist && !assistBusy && <span style={{ fontSize: 12.5, color: "var(--text-3)" }}>Click Suggest for three replies in your voice.</span>}
            </div>
          </div>
        )}
      </section>

      {/* ── Right: context ── */}
      <aside className="tx-rail">
        {!open ? null : !ctx ? <div className="viewsub">Loading…</div> : (
          <>
            {assist?.summary && <div className="tx-card tx-summary"><div className="tx-card-h">Where this stands</div>{assist.summary}</div>}
            <div className="tx-card">
              <div className="tx-card-h">Contact</div>
              <div className="tx-kv"><b>{ctx.contact?.name ?? ctx.owner?.name ?? "Unknown number"}</b></div>
              {ctx.owner && <div className="tx-kv">🚙 {ctx.owner.version === "both" ? "V1 + V2" : (ctx.owner.version ?? "").toUpperCase()} camper owner{ctx.owner.order ? ` · order ${ctx.owner.order}` : ""}{ctx.owner.orderAt ? ` · ${new Date(ctx.owner.orderAt).toLocaleDateString([], { month: "short", year: "numeric" })}` : ""}{ctx.owner.city ? ` · ${ctx.owner.city}, ${ctx.owner.state ?? ""}` : ""}</div>}
              {ctx.contact?.email && <div className="tx-kv">{ctx.contact.email}</div>}
              {ctx.contact?.dnc && <div className="tx-kv" style={{ color: "var(--crit)", fontWeight: 700 }}>DNC — do not contact</div>}
              {ctx.contact?.smsConsent === "opted_out" && <div className="tx-kv" style={{ color: "var(--crit)" }}>Texted STOP</div>}
              {!ctx.contact && <Link href={`/crm?new=${encodeURIComponent(open)}`} className="btn ghost" style={{ padding: "4px 10px", fontSize: 12.5, marginTop: 6 }}>Create deal from this number</Link>}
            </div>
            {ctx.deal && (
              <div className="tx-card">
                <div className="tx-card-h">Deal</div>
                <Link href={`/crm/deal/${ctx.deal.id}`} style={{ color: "var(--accent-2)", fontWeight: 650, fontSize: 13.5 }}>{ctx.deal.title}</Link>
                <div className="tx-kv">{[ctx.deal.stage, ctx.deal.source, ctx.deal.owner ? `owner ${ctx.deal.owner}` : null].filter(Boolean).join(" · ")}</div>
                {ctx.deal.truck && <div className="tx-kv">🛻 {ctx.deal.truck}</div>}
                {ctx.deal.value != null && ctx.deal.value > 0 && <div className="tx-kv">{usd(ctx.deal.value)}</div>}
                {ctx.profile?.summary && <div className="tx-kv" style={{ color: "var(--text-2)", marginTop: 6, lineHeight: 1.45 }}>{String(ctx.profile.summary).slice(0, 420)}</div>}
              </div>
            )}
            {(ctx.tasks?.length ?? 0) > 0 && (
              <div className="tx-card">
                <div className="tx-card-h">Open tasks</div>
                {ctx.tasks!.map((t) => <div key={t.id} className="tx-kv" style={{ color: Date.parse(t.dueAt) < Date.now() ? "var(--crit)" : undefined }}>{t.subject} <span style={{ color: "var(--text-3)" }}>· {when(t.dueAt)}</span></div>)}
              </div>
            )}
            {(ctx.lastCall || ctx.lastCallSummary) && (
              <div className="tx-card">
                <div className="tx-card-h">Last call</div>
                {ctx.lastCall && <div className="tx-kv">{when(ctx.lastCall.at)} · {ctx.lastCall.direction === "incoming" ? "inbound" : "outbound"}{ctx.lastCall.seconds ? ` · ${Math.round(ctx.lastCall.seconds / 60)}m` : ""}{ctx.lastCall.kind ? ` · ${ctx.lastCall.kind}` : ""}</div>}
                {ctx.lastCallSummary && <div className="tx-kv" style={{ color: "var(--text-2)" }}>{String(ctx.lastCallSummary).slice(0, 320)}</div>}
              </div>
            )}
            {ctx.campaign && <div className="tx-card"><div className="tx-card-h">Campaign</div><div className="tx-kv">📣 {ctx.campaign.name} · step {ctx.campaign.step}{ctx.campaign.nextAt ? ` · next ${when(ctx.campaign.nextAt)}` : ""}</div></div>}
            {ctx.quote && (
              <div className="tx-card">
                <div className="tx-card-h">Quote</div>
                <div className="tx-kv"><b>{ctx.quote.quote_number}</b> · {ctx.quote.ops_stage ?? "—"} · {usd(ctx.quote.total_cents ?? ctx.quote.subtotal_cents)}{ctx.quote.paid_cents ? ` · ${usd(ctx.quote.paid_cents)} paid` : ""}</div>
                {ctx.quote.link && <a href={ctx.quote.link} target="_blank" rel="noreferrer" style={{ color: "var(--accent-2)", fontSize: 12.5 }}>Open in Ops ↗</a>}
              </div>
            )}
            {ctx.links && (
              <div className="tx-card">
                <div className="tx-card-h">Quick links <span style={{ fontWeight: 400, textTransform: "none", letterSpacing: 0 }}>· type /book /build /quote in the composer</span></div>
                <button className="tx-link" onClick={() => setDraft(open, `${ctx.links!.booking}`)}>Booking link</button>
                {ctx.links.savedBuilds.map((u, i) => <button key={u} className="tx-link" onClick={() => setDraft(open, u)}>Saved build{i ? ` ${i + 1}` : ""}</button>)}
              </div>
            )}
          </>
        )}
      </aside>
    </div>
  );
}
