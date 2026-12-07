"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { NavIcon } from "./NavIcon";

/**
 * Email inbox (team@ via Gorgias) — same three-pane shape as Texts:
 * tickets · thread · context rail. Phase 1 (12/5): read, reply / internal
 * note (through Gorgias, as the rep when they've added their key), close /
 * reopen / assign to me, link to a deal, create a deal via the intake engine.
 * Data = our mirror (gorgias_tickets/messages), kept live by webhook + hourly
 * reconcile; list refreshes every 30s.
 */

interface Ticket {
  id: number; subject: string | null; status: string; channel: string | null; customerEmail: string | null; customerName: string | null;
  assignee: string | null; assigneeEmail: string | null; tags: string[]; excerpt: string | null; count: number | null;
  lastAt: string | null; lastReceivedAt: string | null; lastSentAt: string | null; createdAt: string | null; closedAt: string | null;
  needsReply: boolean; contactId: string | null; dealId: string | null; dealTitle: string | null; dealStatus: string | null;
  owner: string | null; ownerEmail: string | null; matchKind: string | null; mine: boolean; aiClass?: string | null; noise?: boolean;
}
const CLASS_LABEL: Record<string, string> = { customer_inquiry: "🟢 customer inquiry", existing_customer_support: "🔧 support (unknown customer)", vendor_solicitation: "📣 vendor / pitch", automated_notification: "🤖 automated", spam: "🚫 spam", internal: "🏠 internal", other: "❔ unclear" };
interface Msg { id: number; from_agent: boolean; public: boolean; channel: string | null; sender_email: string | null; sender_name: string | null; sender_user_email: string | null; subject: string | null; body_text: string | null; body_html: string | null; attachments: { url: string; name: string; content_type?: string; size?: number }[] | null; created_at: string | null; failed_at: string | null }
interface Detail {
  ticket: any; messages: Msg[];
  deal: { id: string; title: string; status: string; valueCents: number | null; truck: string | null; stage: string | null; source: string | null; owner: { name: string; email: string } | null; createdAt: string } | null;
  contact: { id: string; name: string | null; emails: any[]; phones: any[]; dnc: boolean; sms_consent: string | null } | null;
  candidates: { id: string; title: string; status: string; owner: string | null; contact: string | null }[];
  canReplyAsMe: boolean;
}

const ago = (iso: string | null) => { if (!iso) return ""; const m = Math.round((Date.now() - Date.parse(iso)) / 60000); if (m < 1) return "now"; if (m < 60) return `${m}m`; const h = Math.round(m / 60); if (h < 24) return `${h}h`; return `${Math.round(h / 24)}d`; };
const when = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "—");
const initials = (n: string | null, e: string | null) => (n ? n.split(/\s+/).map((w) => w[0]).join("").slice(0, 2).toUpperCase() : (e ?? "?").slice(0, 2).toUpperCase());
const hue = (s: string) => { let h = 0; for (const c of s) h = (h * 31 + c.charCodeAt(0)) % 360; return h; };
const usd = (c: number | null | undefined) => (c == null ? "—" : `$${Math.round(c / 100).toLocaleString()}`);
const KIND: Record<string, string> = { contact: "matched contact", existing_customer: "past customer → won deal", intake: "new lead → routed", manual: "linked by rep", internal: "internal sender", none: "unmatched" };

export function InboxWorkspace({ isAdmin, me }: { isAdmin: boolean; me: string }) {
  const [tickets, setTickets] = useState<Ticket[] | null>(null);
  const [settings, setSettings] = useState<{ setup_at: string | null; last_reconcile_at: string | null; reply_from_address: string | null } | null>(null);
  const [view, setView] = useState<"open" | "closed" | "all">("open");
  const [mine, setMine] = useState(false);
  const [showNoise, setShowNoise] = useState(false);
  const [q, setQ] = useState("");
  const [open, setOpen] = useState<number | null>(null);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [compose, setCompose] = useState("");
  const [mode, setMode] = useState<"reply" | "note">("reply");
  const [busy, setBusy] = useState(false);
  const [flash, setFlash] = useState<string | null>(null);
  const [showHtml, setShowHtml] = useState(false);
  const [linkQ, setLinkQ] = useState("");
  const [linkHits, setLinkHits] = useState<{ id: string; title: string; status: string }[]>([]);

  const load = useCallback(() => fetch(`/api/inbox?view=${view}${mine ? "&mine=1" : ""}${q.trim() ? `&q=${encodeURIComponent(q.trim())}` : ""}`).then((r) => (r.ok ? r.json() : null)).then((d) => { if (d) { setTickets(d.tickets); setSettings(d.settings); } }).catch(() => {}), [view, mine, q]);
  useEffect(() => { void load(); const iv = setInterval(() => { if (!document.hidden) void load(); }, 30_000); return () => clearInterval(iv); }, [load]);
  const loadDetail = useCallback(() => { if (!open) return; fetch(`/api/inbox/${open}`).then((r) => (r.ok ? r.json() : null)).then((d) => d && setDetail(d)).catch(() => {}); }, [open]);
  useEffect(() => { setDetail(null); setCompose(""); setMode("reply"); setLinkQ(""); setLinkHits([]); void loadDetail(); }, [open, loadDetail]);

  const act = async (action: string, extra: Record<string, unknown> = {}) => {
    if (!open) return;
    setBusy(true); setFlash(null);
    const r = await fetch(`/api/inbox/${open}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action, ...extra }) }).then((x) => x.json()).catch(() => ({ error: "network" }));
    setBusy(false);
    if (r.error) { setFlash(`⚠ ${r.error}`); return false; }
    if (r.note) setFlash(r.note);
    void loadDetail(); void load();
    return true;
  };
  const send = async () => { if (!compose.trim()) return; const ok = await act(mode, { body: compose }); if (ok) setCompose(""); };

  useEffect(() => {
    if (!linkQ.trim()) { setLinkHits([]); return; }
    const t = setTimeout(() => fetch(`/api/crm/deals?q=${encodeURIComponent(linkQ.trim())}&status=all`).then((r) => (r.ok ? r.json() : null)).then((d) => setLinkHits((d?.deals ?? []).slice(0, 8).map((x: any) => ({ id: x.id, title: x.title, status: x.status })))).catch(() => setLinkHits([])), 300);
    return () => clearTimeout(t);
  }, [linkQ]);

  const everything = tickets ?? [];
  const noiseList = everything.filter((t) => t.noise);
  const noiseCount = noiseList.length;
  const all = everything.filter((t) => !t.noise);
  const needs = all.filter((t) => t.needsReply).sort((a, b) => (a.lastReceivedAt ?? "").localeCompare(b.lastReceivedAt ?? ""));
  const unmatched = all.filter((t) => !t.needsReply && !t.dealId && t.status === "open");
  const rest = all.filter((t) => !t.needsReply && !(!t.dealId && t.status === "open"));
  // Noise (vendors / automated / spam / internal, AI-triaged) is never hidden —
  // it sits in its own collapsed section at the bottom so our counts match
  // what the team sees in Gorgias (12/7).
  const sections = view === "open"
    ? [{ key: "needs", title: "Needs reply", items: needs, hint: "customer wrote last" }, { key: "unmatched", title: "No deal yet", items: unmatched, hint: "link or create" }, { key: "rest", title: "Waiting on them", items: rest }, { key: "noise", title: "Noise", items: noiseList, hint: "vendors · automated · spam", collapsed: true }]
    : [{ key: view, title: view === "closed" ? "Closed" : "All", items: all }, { key: "noise", title: "Noise", items: noiseList, hint: "vendors · automated · spam", collapsed: true }];
  const current = useMemo(() => all.find((t) => t.id === open) ?? null, [all, open]);
  const notSetUp = settings && !settings.setup_at;

  return (
    <div className="tx-workspace">
      <aside className="tx-list">
        <div className="tx-list-head">
          <div className="tx-search"><NavIcon name="search" size={14} /><input placeholder="Search subject, sender, text…" value={q} onChange={(e) => setQ(e.target.value)} /></div>
        </div>
        <div className="tx-tabs">
          {(["open", "closed", "all"] as const).map((k) => <button key={k} className={view === k ? "active" : ""} onClick={() => setView(k)}>{k === "open" ? `Open${needs.length ? ` · ${needs.length}` : ""}` : k[0].toUpperCase() + k.slice(1)}</button>)}
          <button className={mine ? "active" : ""} style={{ marginLeft: "auto" }} onClick={() => setMine((v) => !v)} title="Only tickets on deals I own or assigned to me">Mine</button>

        </div>
        <div className="tx-threads">
          {tickets === null && <div className="viewsub" style={{ padding: 12 }}>Loading…</div>}
          {notSetUp && <div className="viewsub" style={{ padding: 12 }}>Gorgias isn't connected yet{isAdmin ? " — add the API key in Vercel and run setup (docs/gorgias-integration.md)." : "."}</div>}
          {tickets !== null && all.length === 0 && !notSetUp && <div className="viewsub" style={{ padding: 12 }}>{view === "open" ? "Inbox zero." : "Nothing here."}</div>}
          {sections.map((s: { key: string; title: string; items: Ticket[]; hint?: string; collapsed?: boolean }) => s.items.length > 0 && (
            <div key={s.key}>
              <div className="tx-section" style={s.collapsed ? { cursor: "pointer" } : undefined} onClick={s.collapsed ? () => setShowNoise((v) => !v) : undefined} title={s.collapsed ? (showNoise ? "Collapse" : "Expand") : undefined}>
                {s.collapsed ? (showNoise ? "▾ " : "▸ ") : ""}{s.title} <span>{s.items.length}</span>{s.hint && <em>{s.hint}</em>}
              </div>
              {(!s.collapsed || showNoise) && s.items.map((t) => (
                <div key={t.id} className={`tx-thread${open === t.id ? " open" : ""}${t.needsReply ? " needs" : ""}`} onClick={() => setOpen(t.id)}>
                  <div className="tx-avatar" style={{ background: `hsl(${hue(t.customerEmail ?? String(t.id))} 45% 32%)` }}>{initials(t.customerName, t.customerEmail)}</div>
                  <div className="tx-main">
                    <div className="tx-row1"><b>{t.customerName ?? t.customerEmail ?? "Unknown"}</b><span className="tx-time">{t.needsReply ? <span className="tx-wait">{ago(t.lastReceivedAt)} waiting</span> : ago(t.lastAt)}</span></div>
                    <div className="tx-row2"><span className="tx-preview"><b style={{ fontWeight: 600 }}>{t.subject ?? "(no subject)"}</b>{t.excerpt ? ` — ${t.excerpt}` : ""}</span></div>
                    <div className="tx-row3">
                      {t.dealTitle ? <span className="tx-chip" title={`Deal ${t.dealStatus}`}>{t.dealStatus === "won" ? "🏁 " : ""}{t.dealTitle.slice(0, 26)}</span> : <span className={`tx-chip${t.noise ? "" : " warn"}`} title={t.aiClass ? `AI triage: ${CLASS_LABEL[t.aiClass] ?? t.aiClass}` : undefined}>{t.noise ? (CLASS_LABEL[t.aiClass ?? ""] ?? "noise") : "no deal"}</span>}
                      {t.owner && <span className="tx-chip">{t.owner.split(" ")[0]}</span>}
                      {t.assignee && <span className="tx-chip" title="Gorgias assignee">🎧 {t.assignee.split(" ")[0]}</span>}
                      {t.tags.slice(0, 2).map((g) => <span key={g} className="tx-chip">{g}</span>)}
                      {t.status === "closed" && <span className="tx-chip">closed</span>}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          ))}
        </div>
        <div className="tx-keys">team@ via Gorgias{settings?.last_reconcile_at ? ` · synced ${ago(settings.last_reconcile_at)} ago` : ""}</div>
      </aside>

      <section className="tx-chat">
        {!open || !current ? (
          <div className="tx-empty"><NavIcon name="inbox" size={28} /><div>Gorgias · team@</div><small>{needs.length ? `${needs.length} waiting on a reply` : "Nobody is waiting on a reply"}</small></div>
        ) : (
          <>
            <div className="tx-chat-head">
              <div className="tx-avatar lg" style={{ background: `hsl(${hue(current.customerEmail ?? String(current.id))} 45% 32%)` }}>{initials(current.customerName, current.customerEmail)}</div>
              <div style={{ minWidth: 0 }}>
                <div className="tx-chat-name" style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{current.subject ?? "(no subject)"}</div>
                <div className="tx-chat-sub">{current.customerName ?? ""} {current.customerEmail ? `<${current.customerEmail}>` : ""} · #{current.id} · {current.status}{current.assignee ? ` · 🎧 ${current.assignee}` : ""}</div>
              </div>
              <div className="tx-chat-actions">
                {current.status === "open" ? <button className="btn ghost" disabled={busy} onClick={() => void act("close")}>✓ Close</button> : <button className="btn ghost" disabled={busy} onClick={() => void act("reopen")}>Reopen</button>}
                {current.assigneeEmail !== me && <button className="btn ghost" disabled={busy} title="Assign this ticket to me in Gorgias" onClick={() => void act("assign_me")}>Assign me</button>}
                <a className="btn ghost" href={`https://lonepeakoverland.gorgias.com/app/ticket/${current.id}`} target="_blank" rel="noreferrer" title="Open in Gorgias">🎧</a>
              </div>
            </div>
            <div style={{ flex: 1, overflowY: "auto", padding: 14, display: "flex", flexDirection: "column", gap: 10 }}>
              {!detail && <div className="viewsub">Loading…</div>}
              {detail?.messages.map((m) => {
                const note = !m.public || m.channel === "internal-note";
                return (
                  <div key={m.id} className={`ib-msg${m.from_agent ? " out" : ""}${note ? " note" : ""}`}>
                    <div className="ib-msg-head">
                      <b>{note ? "🗒 " : ""}{m.from_agent ? (m.sender_name ?? m.sender_user_email ?? "Lone Peak") : (m.sender_name ?? m.sender_email ?? "Customer")}</b>
                      {!m.from_agent && m.sender_email && <span>{m.sender_email}</span>}
                      <span>{when(m.created_at)}</span>
                      {m.failed_at && <span style={{ color: "var(--crit)" }}>failed to send</span>}
                      {note && <span>internal note</span>}
                    </div>
                    {showHtml && m.body_html ? <div className="ib-body html" dangerouslySetInnerHTML={{ __html: sanitize(m.body_html) }} /> : <div className="ib-body">{m.body_text ?? "(no text)"}</div>}
                    {(m.attachments ?? []).length > 0 && <div>{(m.attachments ?? []).map((a, i) => <a key={i} className="ib-att" href={a.url} target="_blank" rel="noreferrer">📎 {a.name}{a.size ? ` · ${Math.round(a.size / 1024)}k` : ""}</a>)}</div>}
                  </div>
                );
              })}
              {detail && <button className="btn ghost" style={{ alignSelf: "center", fontSize: 12 }} onClick={() => setShowHtml((v) => !v)}>{showHtml ? "Plain text" : "Show formatted"}</button>}
            </div>
            <div className="composer ib-compose" style={{ padding: 10, borderTop: "1px solid var(--border-soft)" }}>
              {flash && <div style={{ fontSize: 12.5, color: flash.startsWith("⚠") ? "var(--crit)" : "var(--text-3)", marginBottom: 6 }}>{flash}</div>}
              <div style={{ display: "flex", gap: 6, marginBottom: 6, alignItems: "center" }}>
                <button className={`btn ghost${mode === "reply" ? " active" : ""}`} style={{ padding: "4px 10px", fontSize: 12.5 }} onClick={() => setMode("reply")}>Reply to customer</button>
                <button className={`btn ghost${mode === "note" ? " active" : ""}`} style={{ padding: "4px 10px", fontSize: 12.5 }} onClick={() => setMode("note")}>Internal note</button>
                <span style={{ marginLeft: "auto", fontSize: 11.5, color: "var(--text-3)" }}>{mode === "reply" ? `from ${settings?.reply_from_address ?? "team@"}${detail && !detail.canReplyAsMe ? " · as shared account (add your key in My Profile)" : " · as you"}` : "only the team sees this"}</span>
              </div>
              <textarea className="vmsel" placeholder={mode === "reply" ? "Write your reply… (plain text; paragraphs become the email)" : "Note for the team…"} value={compose} onChange={(e) => setCompose(e.target.value)} />
              <div style={{ display: "flex", gap: 6, marginTop: 6, justifyContent: "flex-end" }}>
                {mode === "reply" && <button className="btn" disabled={busy || !compose.trim()} onClick={async () => { const ok = await act("reply", { body: compose, close: true }); if (ok) setCompose(""); }}>Send & close</button>}
                <button className="btn primary" disabled={busy || !compose.trim()} onClick={send}>{busy ? "…" : mode === "reply" ? "Send" : "Add note"}</button>
              </div>
            </div>
          </>
        )}
      </section>

      <aside className="tx-rail">
        {current && (
          <>
            <div className="tx-card">
              <div className="tx-card-title">Contact</div>
              <div className="tx-kv"><b>{detail?.contact?.name ?? current.customerName ?? "Unknown"}</b></div>
              {current.customerEmail && <div className="tx-kv">{current.customerEmail}</div>}
              {(detail?.contact?.phones ?? []).slice(0, 2).map((p: any, i: number) => <div key={i} className="tx-kv">{p.e164 ?? p.value}</div>)}
              {detail?.contact?.dnc && <div className="tx-kv" style={{ color: "var(--crit)" }}>DNC</div>}
              <div className="tx-kv" style={{ color: "var(--text-3)", fontSize: 11.5 }}>{KIND[current.matchKind ?? "none"] ?? current.matchKind}{current.aiClass ? ` · ${CLASS_LABEL[current.aiClass] ?? current.aiClass}` : ""}{detail?.ticket?.ai_reason ? ` — ${detail.ticket.ai_reason}` : ""}</div>
            </div>
            <div className="tx-card">
              <div className="tx-card-title">Deal</div>
              {detail?.deal ? (
                <>
                  <div className="tx-kv"><Link href={`/crm/deal/${detail.deal.id}`} style={{ color: "var(--accent)", fontWeight: 600 }}>{detail.deal.title}</Link></div>
                  <div className="tx-kv">{detail.deal.status}{detail.deal.stage ? ` · ${detail.deal.stage}` : ""}{detail.deal.valueCents ? ` · ${usd(detail.deal.valueCents)}` : ""}</div>
                  {detail.deal.truck && <div className="tx-kv">🛻 {detail.deal.truck}</div>}
                  <div className="tx-kv" style={{ color: "var(--text-3)" }}>{detail.deal.owner ? `Owner ${detail.deal.owner.name}` : "Unassigned (pool)"}{detail.deal.source ? ` · ${detail.deal.source}` : ""}</div>
                  <button className="btn ghost" style={{ marginTop: 6, fontSize: 12 }} disabled={busy} onClick={() => void act("link", { dealId: null })}>Unlink</button>
                </>
              ) : (
                <>
                  <div className="tx-kv" style={{ color: "var(--text-3)" }}>No deal linked.</div>
                  {current.customerEmail && <button className="btn primary" style={{ marginTop: 6, width: "100%" }} disabled={busy} onClick={() => void act("create_deal")} title="Runs the team@ intake engine: new contact + deal, routed to a rep like any lead">＋ Create deal</button>}
                  {detail?.candidates?.length ? (
                    <div style={{ marginTop: 8 }}>
                      <div className="tx-kv" style={{ color: "var(--text-3)", fontSize: 11.5 }}>Looks like it could be:</div>
                      {detail.candidates.map((c) => <button key={c.id} className="btn ghost" style={{ display: "block", width: "100%", textAlign: "left", fontSize: 12, marginTop: 4 }} disabled={busy} onClick={() => void act("link", { dealId: c.id })}>{c.title} <span style={{ color: "var(--text-3)" }}>· {c.status}</span></button>)}
                    </div>
                  ) : null}
                  <input className="vmsel" style={{ marginTop: 8, fontSize: 12.5 }} placeholder="Link to a deal… (search)" value={linkQ} onChange={(e) => setLinkQ(e.target.value)} />
                  {linkHits.map((h) => <button key={h.id} className="btn ghost" style={{ display: "block", width: "100%", textAlign: "left", fontSize: 12, marginTop: 4 }} disabled={busy} onClick={() => void act("link", { dealId: h.id })}>{h.title} <span style={{ color: "var(--text-3)" }}>· {h.status}</span></button>)}
                </>
              )}
            </div>
            <div className="tx-card">
              <div className="tx-card-title">Ticket</div>
              <div className="tx-kv">Opened {when(current.createdAt)}</div>
              <div className="tx-kv">{current.count ?? 0} messages · {current.channel ?? "email"}</div>
              {current.tags.length > 0 && <div className="tx-kv">{current.tags.join(", ")}</div>}
              <button className="btn ghost" style={{ marginTop: 6, fontSize: 12 }} disabled={busy} onClick={() => void act("sync")}>↻ Re-sync from Gorgias</button>
            </div>
          </>
        )}
      </aside>
    </div>
  );
}

/** Strip scripts/handlers/styles from Gorgias HTML before rendering. */
function sanitize(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<style[\s\S]*?<\/style>/gi, "")
    .replace(/\son\w+="[^"]*"/gi, "")
    .replace(/\son\w+='[^']*'/gi, "")
    .replace(/javascript:/gi, "");
}
