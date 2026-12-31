"use client";

import { Fragment, useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { getNotifs, publishNotifs } from "./notifStore";

interface Item {
  id: string; enrollmentId: string; campaignId: string; campaign: string; mode: string; step: number;
  dealId: string; dealTitle: string | null; stage: string | null; truck: string | null; contactName: string | null;
  owner: string; channel: string; to: string; subject: string | null; body: string; generatedBy: string; aiMeta: any;
  status: string; scheduledFor: string | null; approvedBy: string | null; approvedAt: string | null; edited: boolean; sentAt: string | null; error: string | null; createdAt: string;
  enrollment: { current_step: number; hold_reason: string | null; status: string } | null;
  repliedAt: string | null;
}

const fmt = (iso: string | null) => (iso ? new Date(iso).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "—");
const ageDays = (iso: string) => Math.floor((Date.now() - Date.parse(iso)) / 86_400_000);

/**
 * 📬 Outbox — every campaign send waits here for a human. Approve (at its
 * scheduled slot or now), edit first, skip the step, reject, or stop the
 * whole campaign for that deal. Reps see their own; admins can scope.
 */
interface StepStat {
  position: number; channel: string; kind: "ai" | "written"; delayHours: number; autoSend: boolean;
  reached: number; waitingHere: number; awaiting: number; scheduled: number; sent: number; sent7d: number;
  failed: number; skipped: number; rejected: number; edited: number; opened: number | null; clicked: number | null;
  replied: number; leftAfter: Record<string, number>; completedAfter: number | null;
}
interface Summary { id: string; name: string; channel: string; status: string; enrolled: number; active: number; completed: number; exits: Record<string, number>; replied: number; awaiting: number; scheduled: number; sent: number; sent7d: number; failed: number; skipped: number; opened: number; clicked: number; steps?: StepStat[] }
const fmtDelay = (h: number) => (h === 0 ? "immediately" : h % 24 === 0 ? `${h / 24}d` : h < 48 ? `${h}h` : `${Math.round(h / 24)}d`);
const pctOf = (n: number, d: number) => (d > 0 ? `${Math.round((100 * n) / d)}%` : "—");

export function OutboxView() {
  const [data, setData] = useState<{ isAdmin: boolean; me: string; scope: string; reps: { email: string; name: string }[]; items: Item[]; summary?: Summary[]; window?: { from: string | null; to: string | null; enrolled: number } | null } | null>(null);
  // Analytics window for the summary table (remembered per browser). A
  // cohort: people ENROLLED in the window, with their sends and replies.
  const [range, setRangeState] = useState<string>(() => { try { return localStorage.getItem("outboxRange") ?? "all"; } catch { return "all"; } });
  const [custom, setCustomState] = useState<{ from: string; to: string }>(() => { try { return JSON.parse(localStorage.getItem("outboxRangeCustom") ?? "null") ?? { from: "", to: "" }; } catch { return { from: "", to: "" }; } });
  const setRange = (v: string) => { setRangeState(v); try { localStorage.setItem("outboxRange", v); } catch {} };
  const setCustom = (v: { from: string; to: string }) => { setCustomState(v); try { localStorage.setItem("outboxRangeCustom", JSON.stringify(v)); } catch {} };
  const windowQs = (() => {
    const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);
    if (range === "custom") return (custom.from ? `&from=${custom.from}` : "") + (custom.to ? `&to=${custom.to}` : "");
    const n = Number(range);
    return Number.isFinite(n) && n > 0 ? `&from=${day(Date.now() - (n - 1) * 86_400_000)}&to=${day(Date.now())}` : "";
  })();
  const [view, setView] = useState<"pending" | "scheduled" | "sent">("pending");
  // Admins open on the whole team's queue (remembered per browser); reps always see their own.
  const [scope, setScopeState] = useState<string>(() => { try { return localStorage.getItem("outboxScope") ?? "team"; } catch { return "team"; } });
  const setScope = (v: string) => { setScopeState(v); try { localStorage.setItem("outboxScope", v); } catch {} };
  // Campaign filter (all tabs + bulk approve). "" = every campaign.
  const [campaignFilter, setCampaignFilter] = useState<string>("");
  // Summary rows expand to a per-step funnel (▸ chevron; row click still filters).
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [bulkBusy, setBulkBusy] = useState(false);
  const [shown, setShown] = useState(60); // pending cards rendered at once (each is an editor)
  const [err, setErr] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<Record<string, { subject: string; body: string }>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);

  const load = useCallback(() => {
    fetch(`/api/campaigns/outbox?scope=${encodeURIComponent(scope)}${windowQs}`)
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
      .then((d) => {
        setData(d); setErr(null);
        // Keep the Outbox nav pill current as drafts are approved here, ahead
        // of the bell's next poll (reps see their own; admins the team total).
        if (!d.isAdmin || d.scope === "team") publishNotifs(getNotifs(), (d.items ?? []).filter((i: Item) => i.status === "draft").length);
      })
      .catch((e) => setErr(String(e)));
  }, [scope, windowQs]);
  useEffect(() => { load(); }, [load]);

  const act = async (item: Item, action: string, extra: Record<string, unknown> = {}) => {
    setBusy(item.id);
    const d = drafts[item.id];
    const r = await fetch("/api/campaigns/outbox", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: item.id, action, ...(action === "approve" && d ? { subject: d.subject, body: d.body } : {}), ...extra }),
    });
    const j = await r.json().catch(() => ({}));
    setBusy(null);
    if (!r.ok || j.error) { setMsg(`⚠ ${j.error ?? `HTTP ${r.status}`}`); return; }
    // Move the card right away (the refetch below takes a few seconds on a
    // big queue — the approved draft used to linger under "Awaiting").
    setData((prev) => prev ? { ...prev, items: prev.items.map((i) => i.id !== item.id ? i : action === "approve" ? { ...i, status: extra.sendNow ? "sent" : "approved", scheduledFor: j.scheduledFor ?? i.scheduledFor, approvedBy: data?.me ?? i.approvedBy, approvedAt: new Date().toISOString(), ...(d ? { subject: d.subject, body: d.body } : {}) } : action === "skip" ? { ...i, status: "skipped" } : action === "redraft" ? { ...i, status: "rejected" } : { ...i, status: "skipped" }) } : prev);
    setMsg(action === "approve" ? (extra.sendNow ? "Sent ✓" : `Approved — sends ${fmt(j.scheduledFor ?? item.scheduledFor)} ✓`) : action === "skip" ? "Step skipped" : action === "reject" ? "Rejected — they're out of this campaign" : action === "redraft" ? "Draft discarded — a new one arrives on the next pass" : "Campaign stopped");
    setTimeout(() => setMsg(null), 4000);
    load();
  };

  const allItems = data?.items ?? [];
  // Campaigns present in the loaded queue, with how many drafts are waiting in each.
  // (Summary-table campaigns are listed too, so clicking a row always filters,
  // even when that campaign has nothing in the 14-day queue.)
  const campaignOptions = Object.values([...allItems.map((i) => ({ id: i.campaignId, name: i.campaign, status: i.status })), ...(data?.summary ?? []).map((c) => ({ id: c.id, name: c.name, status: "" }))].reduce((acc, i) => {
    const o = acc[i.id] ?? (acc[i.id] = { id: i.id, name: i.name || "(unnamed)", pending: 0, total: 0 });
    if (i.status) { o.total++; if (i.status === "draft") o.pending++; }
    return acc;
  }, {} as Record<string, { id: string; name: string; pending: number; total: number }>)).sort((a, b) => b.pending - a.pending || b.total - a.total || a.name.localeCompare(b.name));
  const filterActive = campaignFilter !== "";
  const items = filterActive ? allItems.filter((i) => i.campaignId === campaignFilter) : allItems;
  const pending = items.filter((i) => i.status === "draft");
  const approved = items.filter((i) => i.status === "approved");
  const recent = items.filter((i) => ["sent", "failed", "skipped"].includes(i.status)).sort((a, b) => (b.sentAt ?? b.createdAt).localeCompare(a.sentAt ?? a.createdAt)).slice(0, 200);

  const card = (item: Item, editable: boolean) => {
    const d = drafts[item.id] ?? { subject: item.subject ?? "", body: item.body };
    const setD = (patch: Partial<{ subject: string; body: string }>) => setDrafts({ ...drafts, [item.id]: { ...d, ...patch } });
    const changed = d.subject !== (item.subject ?? "") || d.body !== item.body;
    return (
      <div key={item.id} className="card" style={{ padding: "12px 14px", marginBottom: 10, opacity: busy === item.id ? 0.6 : 1 }}>
        <div style={{ display: "flex", gap: 10, alignItems: "baseline", flexWrap: "wrap", marginBottom: 6 }}>
          <b style={{ fontSize: 14.5 }}>{item.dealId ? <Link href={`/crm/deal/${item.dealId}`}>{item.dealTitle ?? item.contactName ?? "Deal"}</Link> : item.dealTitle}</b>
          <span style={{ fontSize: 12.5, color: "var(--text-3)" }}>{item.campaign} · step {item.step}{item.mode === "ai" ? " · AI draft" : ""}</span>
          {item.stage && <span className="chip stage" style={{ fontSize: 11.5 }}>{item.stage}</span>}
          {data?.isAdmin && data.scope !== "mine" && <span style={{ fontSize: 12, color: "var(--text-2)" }}>from {item.owner.split("@")[0]}</span>}
          {item.repliedAt && <span style={{ fontSize: 12, color: "var(--good)", fontWeight: 600 }}>↩ replied {fmt(item.repliedAt)}</span>}
          {item.status === "draft" && ageDays(item.createdAt) >= 7 && <span title="Drafted from the deal as it was then — the wording may be out of date. Redraft to rewrite it from today's deal, or skip the step." style={{ fontSize: 11.5, color: "var(--warn, #b7791f)", fontWeight: 600 }}>⏳ drafted {ageDays(item.createdAt)}d ago</span>}
          <span style={{ marginLeft: "auto", fontSize: 12.5, color: item.status === "failed" ? "var(--crit)" : "var(--text-3)" }}>
            {item.status === "sent" ? `sent ${fmt(item.sentAt)}` : item.status === "failed" ? `failed: ${item.error}` : item.status === "skipped" ? `skipped${item.error ? ` — ${item.error}` : ""}` : `scheduled ${fmt(item.scheduledFor)}`}
            {item.edited ? " · edited" : ""}
          </span>
        </div>
        <div style={{ fontSize: 12.5, color: "var(--text-3)", marginBottom: 6 }}>To {item.contactName ?? ""} &lt;{item.to}&gt; · from {item.owner}</div>
        {editable ? (
          <div style={{ display: "grid", gap: 6 }}>
            {item.channel === "email" && <input className="vmsel" style={{ width: "100%", fontWeight: 600 }} value={d.subject} onChange={(e) => setD({ subject: e.target.value })} placeholder="Subject" />}
            <textarea className="vmsel" style={{ width: "100%", minHeight: 150, resize: "vertical", fontFamily: "inherit", lineHeight: 1.45 }} value={d.body} onChange={(e) => setD({ body: e.target.value })} />
            {item.aiMeta?.rationale && <div style={{ fontSize: 12, color: "var(--text-3)" }}>🧠 {item.aiMeta.rationale}</div>}
          </div>
        ) : (
          <div style={{ fontSize: 13, color: "var(--text-2)" }}>
            {item.subject && <b style={{ color: "var(--text-1)" }}>{item.subject} — </b>}
            <span style={{ whiteSpace: "pre-wrap" }}>{item.body.slice(0, 280)}{item.body.length > 280 ? "…" : ""}</span>
          </div>
        )}
        {(item.status === "draft" || item.status === "approved" || item.status === "failed") && (
          <div style={{ display: "flex", gap: 8, marginTop: 10, flexWrap: "wrap", alignItems: "center" }}>
            {item.status !== "approved" && <button className="btn primary" style={{ padding: "6px 14px" }} disabled={busy === item.id} onClick={() => act(item, "approve")}>✓ Approve{changed ? " with edits" : ""}{data?.me && item.owner !== data.me ? ` for ${item.owner.split("@")[0]}` : ""}</button>}
            <button className="btn" style={{ padding: "6px 14px" }} disabled={busy === item.id} onClick={() => act(item, "approve", { sendNow: true })}>Send now</button>
            <button className="btn ghost" style={{ padding: "6px 12px" }} disabled={busy === item.id} onClick={() => act(item, "skip")} title="Don't send this step; continue with the next one">Skip step</button>
            {item.generatedBy === "ai" && item.status === "draft" && <button className="btn ghost" style={{ padding: "6px 12px" }} disabled={busy === item.id} onClick={() => act(item, "redraft")} title="Throw this draft away — the AI writes a new one on the next pass">↻ Redraft</button>}
            <button className="btn ghost" style={{ padding: "6px 12px", color: "var(--crit)" }} disabled={busy === item.id} onClick={() => act(item, "reject")} title="Don't send — this person leaves the campaign (no more steps)">Reject</button>
          </div>
        )}
      </div>
    );
  };

  return (
    <div>
      <div className="viewhead" style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
        <h1>📬 Outbox</h1>
        {data?.isAdmin && (
          <select className="vmsel" style={{ width: "auto" }} value={scope} onChange={(e) => setScope(e.target.value)}>
            <option value="mine">Mine</option>
            <option value="team">Whole team</option>
            {data.reps.map((r) => <option key={r.email} value={`rep:${r.email}`}>{r.name}</option>)}
          </select>
        )}
        {campaignOptions.length > 1 && (
          <select className="vmsel" style={{ width: "auto", maxWidth: 320 }} value={filterActive ? campaignFilter : ""} onChange={(e) => setCampaignFilter(e.target.value)} title="Show one campaign's sends">
            <option value="">All campaigns ({allItems.filter((i) => i.status === "draft").length} waiting)</option>
            {campaignOptions.map((c) => <option key={c.id} value={c.id}>{c.name} ({c.pending} waiting · {c.total} total)</option>)}
          </select>
        )}
        {filterActive && <button className="btn ghost" style={{ padding: "4px 10px", fontSize: 12.5 }} onClick={() => setCampaignFilter("")}>✕ Clear filter</button>}
        {msg && <span style={{ fontSize: 13, color: msg.startsWith("⚠") ? "var(--crit)" : "var(--good)" }}>{msg}</span>}
        <Link href="/settings/campaigns" className="btn ghost" style={{ marginLeft: "auto", padding: "6px 12px", fontSize: 13 }}>📣 Campaigns</Link>
      </div>
      <p className="viewsub">AI-written campaign messages wait here until you approve them, unless the campaign or that step is set to ⚡ send without approval (written steps always send on schedule without stopping here). Approve sends at the scheduled time in the customer's working hours; edit freely first, your edits teach the writer.</p>
      {err && <p className="viewsub" style={{ color: "var(--crit)" }}>{err}</p>}
      {!data && !err && <p className="viewsub">Loading…</p>}
      {data && (
        <>
          {((data.summary ?? []).length > 0 || range !== "all") && (
            <div className="card" style={{ padding: 0, overflowX: "auto", marginBottom: 16 }}>
              <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", padding: "8px 10px 4px", fontSize: 12.5, color: "var(--text-3)" }}>
                <span>Enrolled</span>
                <select className="vmsel" style={{ width: "auto", fontSize: 12.5, padding: "3px 8px" }} value={range} onChange={(e) => setRange(e.target.value)} title="Which people the numbers cover: those who entered the campaign in this window">
                  <option value="all">all time</option>
                  <option value="7">last 7 days</option>
                  <option value="14">last 14 days</option>
                  <option value="30">last 30 days</option>
                  <option value="90">last 90 days</option>
                  <option value="custom">custom…</option>
                </select>
                {range === "custom" && (
                  <>
                    <input className="vmsel" type="date" style={{ width: "auto", fontSize: 12.5, padding: "3px 8px" }} value={custom.from} max={custom.to || undefined} onChange={(e) => setCustom({ ...custom, from: e.target.value })} />
                    <span>to</span>
                    <input className="vmsel" type="date" style={{ width: "auto", fontSize: 12.5, padding: "3px 8px" }} value={custom.to} min={custom.from || undefined} onChange={(e) => setCustom({ ...custom, to: e.target.value })} />
                  </>
                )}
                {data.window && <span>· {data.window.enrolled} enrolled {data.window.from ?? "…"} → {data.window.to ?? "…"}</span>}
              </div>
              {(data.summary ?? []).length === 0 && <div style={{ padding: "4px 10px 10px", fontSize: 13, color: "var(--text-3)" }}>Nobody was enrolled in this window.</div>}
              {(data.summary ?? []).length > 0 && <table style={{ borderCollapse: "collapse", width: "100%", fontSize: 13 }}>
                <thead>
                  <tr style={{ color: "var(--text-3)", fontSize: 12 }}>
                    <th style={{ width: 28 }} />
                    {["Campaign", "In it now", "Enrolled", "Waiting", "Scheduled", "Sent (7d)", "Replied", "Opened", "Clicked", "Left early", "Failed"].map((h, i) => <th key={h} style={{ padding: "8px 10px", textAlign: i ? "right" : "left", whiteSpace: "nowrap" }}>{h}</th>)}
                  </tr>
                </thead>
                <tbody>
                  {(data.summary ?? []).map((c) => {
                    const left = Object.entries(c.exits).filter(([k]) => k !== "replied");
                    const leftN = left.reduce((n, [, v]) => n + v, 0);
                    const td: React.CSSProperties = { padding: "8px 10px", textAlign: "right", borderTop: "1px solid var(--border-soft)", fontVariantNumeric: "tabular-nums" };
                    const isOpen = !!expanded[c.id];
                    const steps = c.steps ?? [];
                    return (<Fragment key={c.id}>
                      <tr onClick={() => setCampaignFilter(campaignFilter === c.id ? "" : c.id)} title={campaignFilter === c.id ? "Click to show all campaigns" : "Click to show only this campaign's sends"}
                        style={{ cursor: "pointer", background: campaignFilter === c.id ? "var(--surface-2)" : undefined }}>
                        <td style={{ ...td, textAlign: "center", padding: "8px 4px" }}>
                          {steps.length > 0 && (
                            <button className="btn ghost" style={{ padding: "0 6px", fontSize: 13, lineHeight: "20px" }} title={isOpen ? "Hide per-step stats" : "Show per-step stats"}
                              onClick={(e) => { e.stopPropagation(); setExpanded((x) => ({ ...x, [c.id]: !isOpen })); }}>{isOpen ? "▾" : "▸"}</button>
                          )}
                        </td>
                        <td style={{ ...td, textAlign: "left" }}>{campaignFilter === c.id ? "● " : ""}<b>{c.name}</b> <span style={{ color: "var(--text-3)", fontSize: 12 }}>{c.channel === "sms" ? "💬 text" : "✉️ email"}{c.status !== "active" ? ` · ${c.status}` : ""}</span></td>
                        <td style={td}>{c.active}</td>
                        <td style={td}>{c.enrolled}</td>
                        <td style={{ ...td, fontWeight: c.awaiting ? 700 : 400 }}>{c.awaiting}</td>
                        <td style={td}>{c.scheduled}</td>
                        <td style={td}>{c.sent} <span style={{ color: "var(--text-3)" }}>({c.sent7d})</span></td>
                        <td style={{ ...td, color: c.replied ? "var(--good)" : undefined, fontWeight: c.replied ? 700 : 400 }}>{c.replied} <span style={{ color: "var(--text-3)", fontWeight: 400 }}>{pctOf(c.replied, c.enrolled)}</span></td>
                        <td style={td}>{c.channel === "email" ? `${c.opened} · ${pctOf(c.opened, c.sent)}` : "—"}</td>
                        <td style={td}>{c.channel === "email" ? `${c.clicked} · ${pctOf(c.clicked, c.sent)}` : "—"}</td>
                        <td style={td} title={left.map(([k, v]) => `${k}: ${v}`).join("\n") || undefined}>{leftN}{leftN ? <span style={{ color: "var(--text-3)", fontSize: 11.5 }}> ({left.map(([k, v]) => `${v} ${k}`).join(", ")})</span> : ""}</td>
                        <td style={{ ...td, color: c.failed ? "var(--crit)" : undefined }}>{c.failed}</td>
                      </tr>
                      {isOpen && (
                        <tr>
                          <td colSpan={12} style={{ padding: "0 10px 10px 38px", borderTop: "1px solid var(--border-soft)", background: "var(--surface-2)" }}>
                            <StepFunnel steps={steps} enrolled={c.enrolled} />
                          </td>
                        </tr>
                      )}
                    </Fragment>);
                  })}
                </tbody>
              </table>}
              <div style={{ padding: "6px 10px 8px", fontSize: 11.5, color: "var(--text-3)" }}>
                {data.window ? "People enrolled in the window above" : "All-time"}, {data.scope === "mine" ? "your deals" : data.scope === "team" ? "whole team" : "this rep"}. <b>Replied</b> = the customer answered and the campaign handed the conversation back to the rep. Text opens and clicks aren&apos;t trackable.
              </div>
            </div>
          )}

          <div style={{ display: "flex", gap: 6, marginBottom: 10 }}>
            {([["pending", `Awaiting approval (${pending.length})`], ["scheduled", `Scheduled (${approved.length})`], ["sent", `Sent & history (${recent.length})`]] as const).map(([k, l]) => (
              <button key={k} className={`btn ${view === k ? "primary" : "ghost"}`} style={{ padding: "5px 12px", fontSize: 13 }} onClick={() => setView(k)}>{l}</button>
            ))}
          </div>
          {view === "pending" && data.isAdmin && pending.length > 1 && (
            <div style={{ display: "flex", gap: 10, alignItems: "center", marginBottom: 10 }}>
              <button className="btn ghost" style={{ padding: "5px 12px", fontSize: 13 }} disabled={bulkBusy} onClick={async () => {
                if (!confirm(`Approve all ${pending.length} drafts${filterActive ? ` in "${campaignOptions.find((c) => c.id === campaignFilter)?.name}"` : ""} as written? Each sends at its scheduled time from the deal owner's account.`)) return;
                setBulkBusy(true);
                let ok = 0;
                for (const it of pending) {
                  const r = await fetch("/api/campaigns/outbox", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: it.id, action: "approve", ...(drafts[it.id] ? { subject: drafts[it.id].subject, body: drafts[it.id].body } : {}) }) }).catch(() => null);
                  if (r?.ok) { ok++; setData((prev) => prev ? { ...prev, items: prev.items.map((i) => i.id === it.id ? { ...i, status: "approved" } : i) } : prev); }
                }
                setBulkBusy(false);
                setMsg(`Approved ${ok} of ${pending.length} ✓`);
                load();
              }}>{bulkBusy ? "Approving…" : `✓ Approve all ${pending.length}${filterActive ? " in this campaign" : ""}`}</button>
              {(() => {
                const scopeLabel = filterActive ? ` in "${campaignOptions.find((c) => c.id === campaignFilter)?.name}"` : "";
                const aiPending = pending.filter((i) => i.generatedBy === "ai");
                const run = async (ids: string[], action: "redraft" | "skip", verb: string) => {
                  setBulkBusy(true);
                  let ok = 0;
                  for (const id of ids) {
                    const r = await fetch("/api/campaigns/outbox", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id, action }) }).catch(() => null);
                    if (r?.ok) { ok++; setData((prev) => prev ? { ...prev, items: prev.items.map((i) => i.id === id ? { ...i, status: action === "skip" ? "skipped" : "rejected" } : i) } : prev); }
                  }
                  setBulkBusy(false);
                  setMsg(`${verb} ${ok} of ${ids.length} ✓`);
                  load();
                };
                return (
                  <>
                    {aiPending.length > 1 && <button className="btn ghost" style={{ padding: "5px 12px", fontSize: 13 }} disabled={bulkBusy} title="Throw these AI drafts away; the engine rewrites each from the deal as it is today (same step, new wording). Written steps are left alone." onClick={() => { if (confirm(`Redraft all ${aiPending.length} AI drafts${scopeLabel}? Each is rewritten from today's deal on the engine's next pass and comes back here for approval.`)) run(aiPending.map((i) => i.id), "redraft", "Redrafting"); }}>↻ Redraft all {aiPending.length}</button>}
                    <button className="btn ghost" style={{ padding: "5px 12px", fontSize: 13 }} disabled={bulkBusy} title="Don't send these; each person moves on to the next step of their campaign." onClick={() => { if (confirm(`Skip all ${pending.length} drafts${scopeLabel}? Nothing is sent for this step; each person moves on to their next step.`)) run(pending.map((i) => i.id), "skip", "Skipped"); }}>⤼ Skip all {pending.length}</button>
                  </>
                );
              })()}
              <span style={{ fontSize: 12, color: "var(--text-3)" }}>Approving on a rep&apos;s behalf sends from their account; your name is recorded as the approver.</span>
            </div>
          )}
          {view === "pending" && (pending.length === 0 ? <div className="viewsub" style={{ marginTop: 0 }}>{filterActive ? "Nothing waiting in this campaign." : "Nothing waiting. 🎉 Written (macro) campaigns skip approval and go straight to Scheduled."}</div> : <>{pending.slice(0, shown).map((i) => card(i, true))}{pending.length > shown && <button className="btn ghost" style={{ padding: "6px 14px" }} onClick={() => setShown((n) => n + 60)}>Show more — {pending.length - shown} more waiting</button>}</>)}
          {view === "scheduled" && (approved.length === 0 ? <div className="viewsub" style={{ marginTop: 0 }}>Nothing scheduled{filterActive ? " in this campaign" : ""}.</div> : approved.map((i) => card(i, false)))}
          {view === "sent" && (recent.length === 0 ? <div className="viewsub" style={{ marginTop: 0 }}>Nothing sent in the last 14 days{filterActive ? " in this campaign" : ""}.</div> : recent.map((i) => card(i, false)))}
        </>
      )}
    </div>
  );
}


/** Per-step funnel under an expanded campaign row: how many people reached
 *  each step, what happened to the send, and what happened to them after. */
function StepFunnel({ steps, enrolled }: { steps: StepStat[]; enrolled: number }) {
  const th: React.CSSProperties = { padding: "6px 8px", textAlign: "right", whiteSpace: "nowrap", color: "var(--text-3)", fontSize: 11.5, fontWeight: 600 };
  const td: React.CSSProperties = { padding: "5px 8px", textAlign: "right", fontVariantNumeric: "tabular-nums", borderTop: "1px solid var(--border-soft)", fontSize: 12.5 };
  const dim: React.CSSProperties = { color: "var(--text-3)", fontWeight: 400 };
  const pct = (n: number | null, d: number) => (n == null ? "—" : d > 0 ? `${Math.round((100 * n) / d)}%` : "—");
  return (
    <div style={{ marginTop: 6 }}>
      <table style={{ borderCollapse: "collapse", width: "100%" }}>
        <thead>
          <tr>
            <th style={{ ...th, textAlign: "left" }}>Step</th>
            <th style={{ ...th, textAlign: "left" }}>When</th>
            <th style={th} title="People whose next send is this step and nothing is drafted yet">Not drafted</th>
            <th style={th} title="Distinct people a send was created for at this step">Reached</th>
            <th style={th}>Waiting</th>
            <th style={th}>Scheduled</th>
            <th style={th}>Sent (7d)</th>
            <th style={th} title="Of what was sent, how many were edited before approval (a signal the draft needed work)">Edited</th>
            <th style={th} title="Replies that arrived after this step and before the next one">Replied</th>
            <th style={th}>Opened</th>
            <th style={th}>Clicked</th>
            <th style={th} title="Skipped or rejected in the Outbox">Skipped</th>
            <th style={th}>Failed</th>
            <th style={th} title="People who left the campaign with this as their last step (replies not counted — those are above)">Left after</th>
          </tr>
        </thead>
        <tbody>
          {steps.map((s) => {
            const left = Object.entries(s.leftAfter);
            const leftN = left.reduce((n, [, v]) => n + v, 0);
            return (
              <tr key={s.position}>
                <td style={{ ...td, textAlign: "left", whiteSpace: "nowrap" }}>
                  <b>Step {s.position + 1}</b> <span style={dim}>{s.channel === "sms" ? "💬" : "✉️"} {s.kind === "ai" ? "AI" : "written"}</span>
                  {s.kind === "ai" && (s.autoSend ? <span style={{ fontSize: 11, color: "var(--accent)", marginLeft: 6 }} title="AI drafts at this step send on schedule without Outbox approval">⚡ auto</span> : <span style={{ ...dim, fontSize: 11, marginLeft: 6 }} title="AI drafts at this step wait for approval">reviewed</span>)}
                </td>
                <td style={{ ...td, textAlign: "left", ...dim }}>{s.position === 0 ? (s.delayHours === 0 ? "on enrollment" : `${fmtDelay(s.delayHours)} after enrollment`) : `${fmtDelay(s.delayHours)} after step ${s.position}`}</td>
                <td style={{ ...td, ...(s.waitingHere ? {} : dim) }}>{s.waitingHere}</td>
                <td style={td}>{s.reached} <span style={dim}>{pct(s.reached, enrolled)}</span></td>
                <td style={{ ...td, fontWeight: s.awaiting ? 700 : 400 }}>{s.awaiting}</td>
                <td style={td}>{s.scheduled}</td>
                <td style={td}>{s.sent} <span style={dim}>({s.sent7d})</span></td>
                <td style={td}>{s.sent ? <>{s.edited} <span style={dim}>{pct(s.edited, s.sent)}</span></> : "—"}</td>
                <td style={{ ...td, color: s.replied ? "var(--good)" : undefined, fontWeight: s.replied ? 700 : 400 }}>{s.replied} <span style={dim}>{pct(s.replied, s.sent)}</span></td>
                <td style={td}>{s.opened == null ? "—" : <>{s.opened} <span style={dim}>{pct(s.opened, s.sent)}</span></>}</td>
                <td style={td}>{s.clicked == null ? "—" : <>{s.clicked} <span style={dim}>{pct(s.clicked, s.sent)}</span></>}</td>
                <td style={td}>{s.skipped + s.rejected}{s.rejected ? <span style={dim}> ({s.rejected} rejected)</span> : ""}</td>
                <td style={{ ...td, color: s.failed ? "var(--crit)" : undefined }}>{s.failed}</td>
                <td style={td} title={left.map(([k, v]) => `${k}: ${v}`).join("\n") || undefined}>
                  {leftN}{leftN ? <span style={{ ...dim, fontSize: 11 }}> ({left.map(([k, v]) => `${v} ${k}`).join(", ")})</span> : ""}
                  {s.completedAfter != null && s.completedAfter > 0 ? <span style={{ ...dim, fontSize: 11 }}> · {s.completedAfter} finished</span> : ""}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <div style={{ fontSize: 11 , color: "var(--text-3)", marginTop: 4 }}>
        Reached % is of everyone ever enrolled. Replied / Opened / Clicked / Edited % are of this step&apos;s sends. A reply counts toward the last step sent before it arrived.
      </div>
    </div>
  );
}
