"use client";

import { useEffect, useState } from "react";
import { newOutboundCall } from "./phoneClient";
import { openChat } from "./chatDockStore";

/**
 * 🏕 Demo Finder — reps type a prospect's area (zip) and get nearby camper
 * owners to ask about hosting/showing a demo. Owner says yes → mark willing
 * (warm). Call via the softphone, text via the chat dock (full thread, same as
 * everywhere else), see past texts + emails (History), or open their Shopify
 * order to see accessories. V1/V2 badge per owner.
 */

interface HistoryItem { id: string; kind: "sms" | "email"; direction: "inbound" | "outbound"; at: string | null; rep: string | null; subject: string | null; body: string; status: string | null }

/** Client-side E.164 (matches lib/identity normalizePhone for US/CA). */
function e164(phone: string | null): string | null {
  if (!phone) return null;
  const d = phone.replace(/\D/g, "");
  if (d.length === 10) return `+1${d}`;
  if (d.length === 11 && d.startsWith("1")) return `+${d}`;
  return phone.trim().startsWith("+") && d.length >= 8 ? `+${d}` : null;
}

interface Owner {
  id: string;
  name: string;
  email: string | null;
  phone: string | null;
  city: string | null;
  state: string | null;
  zip: string | null;
  miles: number | null;
  version: "v1" | "v2" | "both";
  truck?: string | null;
  willing: boolean;
  optedOut?: boolean;
  optedOutAt?: string | null;
  optedOutBy?: string | null;
  optedOutReason?: string | null;
  orderName: string | null;
  orderAt: string | null;
  items: { sku: string | null; title: string | null; qty: number }[];
  contactId: string | null;
  shopifyUrl: string | null;
}

function miles(a: [number, number], b: [number, number]): number {
  const toRad = (d: number) => (d * Math.PI) / 180;
  const R = 3958.8;
  const dLat = toRad(b[0] - a[0]), dLng = toRad(b[1] - a[1]);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a[0])) * Math.cos(toRad(b[0])) * Math.sin(dLng / 2) ** 2;
  return Math.round(2 * R * Math.asin(Math.sqrt(h)));
}

const VERSION_BADGE: Record<string, { label: string; color: string }> = {
  v1: { label: "V1", color: "#7c8aa0" },
  v2: { label: "V2", color: "#3aa0e8" },
  both: { label: "V1+V2", color: "#9a7be0" },
};

export function DemoFinderView({ isAdmin = false }: { isAdmin?: boolean }) {
  const [zip, setZip] = useState("");
  const [name, setName] = useState(""); // name / email / city / truck lookup — works with or without a zip
  const [radius, setRadius] = useState(150);
  const [version, setVersion] = useState<"all" | "v1" | "v2">("all");
  const [willingOnly, setWillingOnly] = useState(false);
  const [showOptedOut, setShowOptedOut] = useState(false); // admin: review / undo "don't contact" marks
  const [owners, setOwners] = useState<Owner[] | null>(null);
  const [origin, setOrigin] = useState<[number, number] | null>(null);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const search = async () => {
    const hasZip = /\d{5}/.test(zip);
    if (!hasZip && !name.trim()) {
      setErr("Enter a zip to find owners nearby, or a name to look someone up");
      return;
    }
    setLoading(true);
    setErr(null);
    const qs = new URLSearchParams({ radius: String(radius) });
    if (hasZip) qs.set("zip", zip);
    if (name.trim()) qs.set("q", name.trim());
    if (version !== "all") qs.set("version", version);
    if (willingOnly) qs.set("willing", "1");
    if (showOptedOut) qs.set("optedOut", "1");
    const r = await fetch(`/api/crm/demo-finder?${qs}`).catch(() => null);
    setLoading(false);
    if (!r?.ok) {
      const d = await r?.json().catch(() => ({}));
      setErr(d?.error ?? "Search failed");
      setOwners(null);
      return;
    }
    const d = await r.json();
    setOrigin(d.origin ? [d.origin.lat, d.origin.lng] : null);
    setOwners(d.owners);
  };

  return (
    <>
      <div className="viewhead"><h1>🏕 Demo Finder</h1></div>
      <p className="viewsub">
        Find camper owners near your prospect who might host or show a demo. When an owner agrees, mark them
        willing — they&apos;ll show as warm for next time. If an owner says they don&apos;t want to be asked about demos, use
        <b> 🚫 Don&apos;t contact</b> and they&apos;ll drop off everyone&apos;s results for good.
      </p>

      <div className="card" style={{ padding: "14px 16px", marginBottom: 16, display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
        <input
          className="vmsel"
          style={{ width: 220 }}
          placeholder="Name, email, city or truck…"
          value={name}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && void search()}
        />
        <input
          className="vmsel"
          style={{ width: 130 }}
          placeholder="Prospect zip"
          value={zip}
          onChange={(e) => setZip(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && void search()}
          inputMode="numeric"
        />
        <select className="vmsel" style={{ width: "auto" }} value={radius} onChange={(e) => setRadius(Number(e.target.value))}>
          {[50, 100, 150, 250, 500].map((r) => <option key={r} value={r}>within {r} mi</option>)}
        </select>
        <select className="vmsel" style={{ width: "auto" }} value={version} onChange={(e) => setVersion(e.target.value as any)}>
          <option value="all">V1 & V2</option>
          <option value="v1">V1 only</option>
          <option value="v2">V2 only</option>
        </select>
        <label style={{ display: "inline-flex", alignItems: "center", gap: 5, fontSize: 13.5, cursor: "pointer" }}>
          <input type="checkbox" checked={willingOnly} onChange={(e) => setWillingOnly(e.target.checked)} />
          ⭐ Willing only
        </label>
        {isAdmin && (
          <label style={{ display: "inline-flex", alignItems: "center", gap: 5, fontSize: 13.5, cursor: "pointer", color: "var(--text-3)" }} title="Admin: list the owners who asked not to be contacted about demos (to review or undo)">
            <input type="checkbox" checked={showOptedOut} onChange={(e) => setShowOptedOut(e.target.checked)} />
            🚫 Opted out only
          </label>
        )}
        <button className="btn primary" onClick={() => void search()} disabled={loading}>
          {loading ? "Searching…" : "Find owners"}
        </button>
      </div>

      {err && <div className="viewsub" style={{ color: "var(--crit)" }}>{err}</div>}
      {owners && (
        <div className="viewsub">{owners.length} owner{owners.length === 1 ? "" : "s"}{origin ? ` within ${radius} miles` : name.trim() ? ` matching “${name.trim()}”` : ""}</div>
      )}

      <div style={{ display: "grid", gap: 10 }}>
        {owners?.map((o) => (
          <OwnerCard
            key={o.id}
            owner={o}
            origin={origin}
            isAdmin={isAdmin}
            onRemoved={() => setOwners((prev) => (prev ?? []).filter((x) => x.id !== o.id))}
            onContact={(name, phone, email) => setOwners((prev) => (prev ?? []).map((x) => (x.id === o.id ? { ...x, name, phone, email } : x)))}
            onAddr={(city, state, zip, m) =>
              setOwners((prev) =>
                (prev ?? [])
                  .map((x) => (x.id === o.id ? { ...x, city, state, zip, miles: m ?? x.miles } : x))
                  .sort((a, b) => (a.miles ?? 1e9) - (b.miles ?? 1e9))
              )
            }
          />
        ))}
      </div>
    </>
  );
}

function OwnerCard({
  owner,
  origin,
  isAdmin,
  onAddr,
  onRemoved,
  onContact,
}: {
  owner: Owner;
  origin: [number, number] | null;
  isAdmin: boolean;
  onAddr: (city: string, state: string, zip: string, m: number | null) => void;
  onRemoved: () => void;
  onContact: (name: string, phone: string | null, email: string | null) => void;
}) {
  const [willing, setWilling] = useState(owner.willing);
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  // Past texts + emails with this owner (lazy — fetched when History opens).
  const [showHistory, setShowHistory] = useState(false);
  const [history, setHistory] = useState<{ items: HistoryItem[]; counts: { sms: number; email: number } } | null>(null);
  const [historyErr, setHistoryErr] = useState<string | null>(null);
  useEffect(() => {
    if (!showHistory || history) return;
    fetch(`/api/crm/demo-finder/history?id=${encodeURIComponent(owner.id)}`)
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
      .then((d) => setHistory({ items: d.items ?? [], counts: d.counts ?? { sms: 0, email: 0 } }))
      .catch((e) => setHistoryErr(String(e)));
  }, [showHistory, history, owner.id]);
  const [editAddr, setEditAddr] = useState(false);
  // Name / phone / email correction (wrong number from Shopify, new email…).
  const [editContact, setEditContact] = useState(false);
  const [cName, setCName] = useState(owner.name);
  const [cPhone, setCPhone] = useState(owner.phone ?? "");
  const [cEmail, setCEmail] = useState(owner.email ?? "");
  const [savingContact, setSavingContact] = useState(false);
  const saveContact = async () => {
    setSavingContact(true);
    const r = await fetch("/api/crm/demo-finder", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: owner.id, op: "contact", name: cName, phone: cPhone, email: cEmail }),
    }).catch(() => null);
    const j = r ? await r.json().catch(() => ({})) : {};
    setSavingContact(false);
    if (!r?.ok || j.error) { setNote(`⚠ ${j.error ?? "Couldn't save contact"}`); setTimeout(() => setNote(null), 5000); return; }
    onContact(j.name, j.phone, j.email);
    setCPhone(j.phone ?? ""); setCEmail(j.email ?? "");
    setHistory(null); // phone/email changed → re-match the thread next time History opens
    setEditContact(false);
    setNote("✓ Contact updated"); setTimeout(() => setNote(null), 4000);
  };
  const [aCity, setACity] = useState(owner.city ?? "");
  const [aState, setAState] = useState(owner.state ?? "");
  const [aZip, setAZip] = useState(owner.zip ?? "");
  const badge = VERSION_BADGE[owner.version] ?? VERSION_BADGE.v1;

  const toggleWilling = async () => {
    const next = !willing;
    setWilling(next);
    await fetch("/api/crm/demo-finder", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: owner.id, willing: next }),
    }).catch(() => {});
  };
  const call = () => {
    if (owner.phone) void newOutboundCall(owner.phone).catch(() => {});
  };
  // Owner asked not to be contacted about demos → off every rep's list.
  // Inline form, not window.prompt — prompt/confirm are no-ops in the companion.
  const [optingOut, setOptingOut] = useState(false);
  const [optReason, setOptReason] = useState("");
  const optOut = async () => {
    const r = await fetch("/api/crm/demo-finder", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: owner.id, op: "optout", optOut: true, reason: optReason }),
    }).catch(() => null);
    if (r?.ok) onRemoved(); else setNote("Couldn't save — try again");
  };
  const undoOptOut = async () => {
    const r = await fetch("/api/crm/demo-finder", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: owner.id, op: "optout", optOut: false }),
    }).catch(() => null);
    if (r?.ok) onRemoved(); else setNote("Couldn't undo — admin only");
  };
  // Text = open the messenger window (full thread, media, scheduling) rather
  // than a one-line composer — reps asked to see the conversation (12/30).
  const text = () => {
    const phone = e164(owner.phone);
    if (!phone) { setNote("No dialable phone on file"); setTimeout(() => setNote(null), 4000); return; }
    openChat({ phone, name: owner.name });
  };

  const saveAddr = async () => {
    if (!/\d{5}/.test(aZip)) { setNote("Enter a 5-digit zip"); return; }
    const r = await fetch("/api/crm/demo-finder", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: owner.id, op: "address", city: aCity, state: aState, zip: aZip }),
    }).catch(() => null);
    if (!r?.ok) { setNote("Address update failed"); return; }
    const d = await r.json();
    const m = origin && d.lat != null ? miles(origin, [d.lat, d.lng]) : null;
    onAddr(aCity.trim(), aState.trim().toUpperCase().slice(0, 2), d.zip, m);
    setEditAddr(false);
    setNote("✓ Address updated" + (m != null ? ` — ${m} mi` : ""));
    setTimeout(() => setNote(null), 4000);
  };

  return (
    <div className="card" style={{ padding: "12px 14px", border: willing ? "1px solid var(--good, #3aa76d)" : undefined }}>
      <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
        <b style={{ fontSize: 15 }}>{owner.name}</b>
        <span style={{ fontSize: 11.5, fontWeight: 700, color: "#fff", background: badge.color, borderRadius: 5, padding: "1px 7px" }}>{badge.label}</span>
        {owner.truck && <span style={{ fontSize: 12.5, color: "var(--text-2)", border: "1px solid var(--border-soft)", borderRadius: 5, padding: "1px 7px" }} title="Truck the camper is on (from the order)">🛻 {owner.truck}</span>}
        {willing && <span style={{ fontSize: 12, color: "var(--good, #3aa76d)", fontWeight: 700 }}>⭐ Willing</span>}
        {owner.optedOut && (
          <span style={{ fontSize: 12, color: "var(--crit)", fontWeight: 700 }} title={owner.optedOutReason ?? undefined}>
            🚫 Don&apos;t contact about demos{owner.optedOutBy ? ` · ${owner.optedOutBy.split("@")[0]}` : ""}{owner.optedOutAt ? ` · ${new Date(owner.optedOutAt).toLocaleDateString("en-US", { month: "short", day: "numeric" })}` : ""}{owner.optedOutReason ? ` — “${owner.optedOutReason}”` : ""}
          </span>
        )}
        <span style={{ fontSize: 13, color: "var(--text-2)" }}>
          {owner.city}{owner.state ? `, ${owner.state}` : ""}{owner.miles != null && <> · <b>{owner.miles} mi</b></>}
        </span>
        <span style={{ marginLeft: "auto", display: "inline-flex", gap: 6, flexWrap: "wrap" }}>
          {owner.phone && <button className="btn ghost" style={{ padding: "4px 10px", fontSize: 13 }} onClick={call}>📞 Call</button>}
          {owner.phone && <button className="btn ghost" style={{ padding: "4px 10px", fontSize: 13 }} onClick={text} title="Open the conversation in the chat dock">💬 Text</button>}
          {(owner.phone || owner.email) && (
            <button className={`btn ${showHistory ? "primary" : "ghost"}`} style={{ padding: "4px 10px", fontSize: 13 }} onClick={() => setShowHistory((v) => !v)} title="Past texts and emails with this owner">
              🕘 History{history ? ` (${history.counts.sms + history.counts.email})` : ""}
            </button>
          )}
          {owner.shopifyUrl && <a href={owner.shopifyUrl} target="_blank" rel="noreferrer" className="btn ghost" style={{ padding: "4px 10px", fontSize: 13 }}>🛍 Shopify →</a>}
          <button className="btn ghost" style={{ padding: "4px 10px", fontSize: 13 }} onClick={() => { setEditContact((v) => !v); setEditAddr(false); setOptingOut(false); }} title="Fix their name, phone or email">✏️ Contact</button>
          <button className="btn ghost" style={{ padding: "4px 10px", fontSize: 13 }} onClick={() => { setEditAddr((v) => !v); setEditContact(false); }} title="Customer moved? Update their location">
            ✎ Address
          </button>
          <button className="btn ghost" style={{ padding: "4px 10px", fontSize: 13 }} onClick={() => setOpen((v) => !v)}>
            {open ? "Hide order" : "View order"}
          </button>
          {owner.optedOut ? (
            isAdmin && (
              <button className="btn ghost" style={{ padding: "4px 12px", fontSize: 13 }} onClick={() => void undoOptOut()} title="Put them back on the demo list">
                ↩ Allow demo contact
              </button>
            )
          ) : (
            <>
              <button
                className={`btn ${willing ? "" : "primary"}`}
                style={{ padding: "4px 12px", fontSize: 13 }}
                onClick={() => void toggleWilling()}
              >
                {willing ? "Unmark" : "⭐ Mark willing"}
              </button>
              <button className="btn ghost" style={{ padding: "4px 10px", fontSize: 13, color: "var(--crit)" }} onClick={() => { setOptingOut((v) => !v); setEditAddr(false); setEditContact(false); }} title="They don't want to be asked about demos — removes them from everyone's results">
                🚫 Don&apos;t contact
              </button>
            </>
          )}
        </span>
      </div>
      <div style={{ fontSize: 12.5, color: "var(--text-3)", marginTop: 3 }}>
        {owner.phone ?? "no phone"} {owner.email ? `· ${owner.email}` : ""}
        {owner.orderName ? ` · order ${owner.orderName}${owner.orderAt ? ` (${new Date(owner.orderAt).toLocaleDateString("en-US", { month: "short", year: "numeric" })})` : ""}` : ""}
      </div>
      {showHistory && (
        <div style={{ marginTop: 8, background: "var(--surface-2)", borderRadius: 8, padding: "8px 10px", maxHeight: 360, overflowY: "auto" }}>
          {historyErr && <div style={{ fontSize: 13, color: "var(--crit)" }}>{historyErr}</div>}
          {!history && !historyErr && <div style={{ fontSize: 13, color: "var(--text-3)" }}>Loading…</div>}
          {history && history.items.length === 0 && <div style={{ fontSize: 13, color: "var(--text-3)" }}>No texts or emails with {owner.name.split(" ")[0]} yet.</div>}
          {history && history.items.length > 0 && (
            <>
              <div style={{ fontSize: 11.5, color: "var(--text-3)", marginBottom: 6 }}>
                {history.counts.sms} text{history.counts.sms === 1 ? "" : "s"} · {history.counts.email} email{history.counts.email === 1 ? "" : "s"} · newest first
              </div>
              {history.items.map((h) => <HistoryRow key={h.id} item={h} who={owner.name.split(" ")[0]} />)}
            </>
          )}
        </div>
      )}
      {optingOut && (
        <div style={{ display: "flex", gap: 6, marginTop: 8, alignItems: "center", flexWrap: "wrap", background: "var(--surface-2)", borderRadius: 8, padding: 8 }}>
          <span style={{ fontSize: 13 }}>Remove <b>{owner.name}</b> from the demo list?</span>
          <input
            className="vmsel"
            style={{ flex: 1, minWidth: 180 }}
            placeholder="What did they say? (optional)"
            value={optReason}
            onChange={(e) => setOptReason(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && void optOut()}
            autoFocus
          />
          <button className="btn primary" style={{ padding: "6px 12px", fontSize: 13, background: "var(--crit)", borderColor: "var(--crit)" }} onClick={() => void optOut()}>Remove</button>
          <button className="btn ghost" style={{ padding: "6px 10px", fontSize: 13 }} onClick={() => setOptingOut(false)}>Cancel</button>
        </div>
      )}
      {editContact && (
        <div style={{ display: "flex", gap: 6, marginTop: 8, alignItems: "center", flexWrap: "wrap" }}>
          <input className="vmsel" style={{ width: 180 }} placeholder="Name" value={cName} onChange={(e) => setCName(e.target.value)} autoFocus />
          <input className="vmsel" style={{ width: 150 }} placeholder="Phone" value={cPhone} onChange={(e) => setCPhone(e.target.value)} inputMode="tel" />
          <input className="vmsel" style={{ width: 220 }} placeholder="Email" value={cEmail} onChange={(e) => setCEmail(e.target.value)} inputMode="email" />
          <button className="btn primary" style={{ padding: "6px 12px", fontSize: 13 }} disabled={savingContact || !cName.trim()} onClick={() => void saveContact()}>{savingContact ? "Saving…" : "Save"}</button>
          <button className="btn ghost" style={{ padding: "6px 10px", fontSize: 13 }} onClick={() => { setEditContact(false); setCName(owner.name); setCPhone(owner.phone ?? ""); setCEmail(owner.email ?? ""); }}>Cancel</button>
          <span style={{ fontSize: 11.5, color: "var(--text-3)" }}>Shopify's values by default; your edit sticks through future syncs.</span>
        </div>
      )}
      {editAddr && (
        <div style={{ display: "flex", gap: 6, marginTop: 8, alignItems: "center", flexWrap: "wrap" }}>
          <input className="vmsel" style={{ width: 160 }} placeholder="City" value={aCity} onChange={(e) => setACity(e.target.value)} />
          <input className="vmsel" style={{ width: 60 }} placeholder="ST" value={aState} onChange={(e) => setAState(e.target.value)} maxLength={2} />
          <input className="vmsel" style={{ width: 90 }} placeholder="Zip" value={aZip} onChange={(e) => setAZip(e.target.value)} inputMode="numeric" />
          <button className="btn primary" style={{ padding: "6px 12px", fontSize: 13 }} onClick={() => void saveAddr()}>Save</button>
          <button className="btn ghost" style={{ padding: "6px 10px", fontSize: 13 }} onClick={() => setEditAddr(false)}>Cancel</button>
          <span style={{ fontSize: 11.5, color: "var(--text-3)" }}>Billing address by default; override if they moved.</span>
        </div>
      )}
      {note && <div style={{ fontSize: 12.5, color: "var(--good)", marginTop: 4 }}>{note}</div>}
      {open && (
        <div style={{ marginTop: 8, borderTop: "1px solid var(--border-soft)", paddingTop: 8 }}>
          <div style={{ fontSize: 12, color: "var(--text-3)", marginBottom: 4 }}>
            Camper order {owner.orderName} — {owner.shopifyUrl && <a href={owner.shopifyUrl} target="_blank" rel="noreferrer" style={{ color: "var(--accent)" }}>full history in Shopify →</a>}
          </div>
          {owner.items.map((it, i) => (
            <div key={i} style={{ fontSize: 13, padding: "1px 0" }}>
              • {it.title}{it.qty && it.qty > 1 ? ` ×${it.qty}` : ""}{it.sku ? <span style={{ color: "var(--text-3)" }}> ({it.sku})</span> : null}
            </div>
          ))}
          {owner.items.length === 0 && <div style={{ fontSize: 13, color: "var(--text-3)" }}>No line items stored.</div>}
        </div>
      )}
    </div>
  );
}


function HistoryRow({ item, who }: { item: HistoryItem; who: string }) {
  const [expanded, setExpanded] = useState(false);
  const inbound = item.direction === "inbound";
  const when = item.at ? new Date(item.at).toLocaleString("en-US", { month: "short", day: "numeric", year: new Date(item.at).getFullYear() === new Date().getFullYear() ? undefined : "numeric", hour: "numeric", minute: "2-digit" }) : "—";
  const body = (item.body ?? "").replace(/\s+/g, " ").trim();
  const long = body.length > 220;
  // Chat-style: the owner's messages sit left in green, ours sit right in the
  // accent tint — direction is readable at a glance, not just from a label.
  const accent = inbound ? "var(--good, #3aa76d)" : "var(--accent, #d95b31)";
  return (
    <div style={{ display: "flex", justifyContent: inbound ? "flex-start" : "flex-end", padding: "4px 0" }}>
      <div style={{ maxWidth: "88%", minWidth: 0, borderLeft: inbound ? `3px solid ${accent}` : undefined, borderRight: inbound ? undefined : `3px solid ${accent}`, background: inbound ? "rgba(58,167,109,0.10)" : "rgba(217,91,49,0.10)", borderRadius: 8, padding: "6px 10px", fontSize: 13 }}>
        <div style={{ display: "flex", gap: 8, alignItems: "baseline", flexWrap: "wrap", fontSize: 12, color: "var(--text-3)" }}>
          <b style={{ color: accent }}>{inbound ? `⬅ ${who} wrote` : `➡ ${item.rep ?? "we"} sent`}</b>
          <span>{item.kind === "sms" ? "💬 text" : "✉️ email"}</span>
          <span>{when}</span>
          {item.status === "failed" && <span style={{ color: "var(--crit)" }}>failed</span>}
        </div>
        {item.subject && <div style={{ fontWeight: 600, marginTop: 2 }}>{item.subject}</div>}
        <div style={{ color: "var(--text-2)", whiteSpace: "pre-wrap", wordBreak: "break-word", marginTop: 2 }}>
          {expanded || !long ? body : `${body.slice(0, 220)}…`}
          {long && <button className="btn ghost" style={{ padding: "0 6px", fontSize: 12, marginLeft: 6 }} onClick={() => setExpanded((v) => !v)}>{expanded ? "less" : "more"}</button>}
        </div>
      </div>
    </div>
  );
}
