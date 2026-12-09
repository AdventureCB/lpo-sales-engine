import type { SupabaseClient } from "@supabase/supabase-js";
import { createHash } from "crypto";
import { envOptional } from "./env";

/**
 * Meta Conversions API — CRM integration (docs/meta-capi.md).
 *
 * The funnel a lead moves through in the CRM is reported to Meta's dataset as
 * server events so campaigns can optimise for leads that convert:
 *   Lead → Contacted → Deposit → Purchase (value) · Lost
 * Matching: hashed email / phone / name (+ city/state when known), external_id
 * (hashed contact id), and fbc rebuilt from the stored fbclid. Events are
 * `action_source: "system_generated"` with `lead_event_source` set, which is
 * what Meta's CRM guide asks for. Deduped by event_id; failures retried.
 */

const GRAPH = "https://graph.facebook.com/v21.0";
export const DATASET_ID = () => envOptional("META_DATASET_ID") ?? "480114723872013";
export const capiConfigured = () => !!envOptional("META_CAPI_TOKEN");

const sha = (v: string) => createHash("sha256").update(v).digest("hex");
const normEmail = (e: unknown) => (typeof e === "string" && e.includes("@") ? e.trim().toLowerCase() : null);
const normPhone = (p: unknown) => { if (typeof p !== "string") return null; const d = p.replace(/\D/g, ""); return d.length >= 10 ? (d.length === 10 ? `1${d}` : d) : null; };
const normName = (n: unknown) => (typeof n === "string" && n.trim() ? n.trim().toLowerCase().replace(/[^a-zÀ-ɏ' -]/g, "") : null);

export interface UserData { em?: string[]; ph?: string[]; fn?: string[]; ln?: string[]; ct?: string[]; st?: string[]; zp?: string[]; country?: string[]; external_id?: string[]; fbc?: string; fbp?: string; lead_id?: string }

export function buildUserData(contact: { id: string; name?: string | null; first_name?: string | null; last_name?: string | null; emails?: any[] | null; phones?: any[] | null; attribution?: any }, owner?: { city?: string | null; state?: string | null; zip?: string | null } | null): { user_data: UserData; keys: string[] } {
  const u: UserData = {};
  const keys: string[] = [];
  const ems = [...new Set((contact.emails ?? []).map((e: any) => normEmail(e?.value)).filter(Boolean))] as string[];
  const phs = [...new Set((contact.phones ?? []).map((p: any) => normPhone(p?.e164 ?? p?.value)).filter(Boolean))] as string[];
  if (ems.length) { u.em = ems.map(sha); keys.push("em"); }
  if (phs.length) { u.ph = phs.map(sha); keys.push("ph"); }
  const first = normName(contact.first_name) ?? normName((contact.name ?? "").split(/\s+/)[0]);
  const last = normName(contact.last_name) ?? (contact.name && contact.name.trim().includes(" ") ? normName(contact.name.trim().split(/\s+/).slice(1).join(" ")) : null);
  if (first) { u.fn = [sha(first)]; keys.push("fn"); }
  if (last) { u.ln = [sha(last)]; keys.push("ln"); }
  if (owner?.city) { u.ct = [sha(owner.city.toLowerCase().replace(/[^a-z]/g, ""))]; keys.push("ct"); }
  if (owner?.state) { u.st = [sha(owner.state.toLowerCase().replace(/[^a-z]/g, "").slice(0, 2))]; keys.push("st"); }
  if (owner?.zip) { u.zp = [sha(String(owner.zip).replace(/\D/g, "").slice(0, 5))]; keys.push("zp"); }
  u.country = [sha("us")];
  u.external_id = [sha(contact.id)]; keys.push("external_id");
  // fbc from the stored click id: fb.1.<click time ms>.<fbclid>
  const a = contact.attribution ?? {};
  const touch = a.last?.fbclid && a.last.fbclid !== "1" ? a.last : a.first?.fbclid && a.first.fbclid !== "1" ? a.first : null;
  if (touch) { const ts = touch.at ? Date.parse(touch.at) : NaN; u.fbc = `fb.1.${Number.isFinite(ts) ? ts : Date.now()}.${touch.fbclid}`; keys.push("fbc"); }
  if (typeof a.fbp === "string") { u.fbp = a.fbp; keys.push("fbp"); }
  if (typeof a.meta_lead_id === "string") { u.lead_id = a.meta_lead_id; keys.push("lead_id"); }
  return { user_data: u, keys };
}

export interface CapiEvent { event_name: string; event_time: number; event_id: string; action_source: "website" | "system_generated"; user_data: UserData; custom_data?: Record<string, unknown>; event_source_url?: string }

export async function sendBatch(events: CapiEvent[], opts: { testCode?: string | null } = {}): Promise<{ ok: boolean; status: number; body: any }> {
  const token = envOptional("META_CAPI_TOKEN");
  if (!token) throw new Error("META_CAPI_TOKEN not configured");
  const payload: Record<string, unknown> = { data: events, access_token: token };
  const test = opts.testCode ?? envOptional("META_CAPI_TEST_CODE");
  if (test) payload.test_event_code = test;
  const res = await fetch(`${GRAPH}/${DATASET_ID()}/events`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload), signal: AbortSignal.timeout(20_000) });
  const body = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, body };
}

// Website-lead model (12/9): Meta's CRM / Conversion Leads program needs Instant
// Forms lead_ids, which website leads don't have. So CRM stages go out as
// WEBSITE events under custom names — never the standard Lead / Purchase the
// Shopify pixel already fires (that would double-count leads and revenue).
// Ads optimise on a Custom Conversion built from one of these.
const STAGE_EVENT: Record<string, { name: string; lead_stage: string } | null> = {
  Lead: null, // the pixel's Lead on form submit covers it
  Contacted: { name: "LeadContacted", lead_stage: "contacted" },
  Deposit: { name: "DepositPlaced", lead_stage: "deposit" },
  Purchase: { name: "CamperPurchase", lead_stage: "won" },
  Lost: { name: "LeadLost", lead_stage: "lost" },
};
const SITE = "https://lonepeakoverland.com";
function sourceUrl(attribution: any): string {
  const lp = attribution?.first?.lp ?? attribution?.last?.lp;
  if (typeof lp === "string" && lp) return lp.startsWith("http") ? lp.split("?")[0] : `${SITE}${lp.startsWith("/") ? "" : "/"}${lp.split("?")[0]}`;
  return SITE;
}

/** Find new funnel transitions, queue them, and send everything pending. */
export async function syncFunnelEvents(db: SupabaseClient, opts: { lookbackDays?: number; dryRun?: boolean; max?: number } = {}): Promise<{ queued: number; sent: number; failed: number; skipped: number; sample?: unknown; error?: string }> {
  const out = { queued: 0, sent: 0, failed: 0, skipped: 0 } as { queued: number; sent: number; failed: number; skipped: number; sample?: unknown; error?: string };
  // Watermark: newest event we've recorded, minus a safety overlap; first run looks back `lookbackDays`.
  const { data: last } = await db.from("meta_capi_events").select("event_time").order("event_time", { ascending: false }).limit(1).maybeSingle();
  // An explicit lookback wins (backfills / repairs); otherwise resume from the newest recorded event minus a 6h overlap.
  const since = opts.lookbackDays ? new Date(Date.now() - opts.lookbackDays * 86_400_000).toISOString()
    : last?.event_time ? new Date(Date.parse(last.event_time) - 6 * 3_600_000).toISOString() : new Date(Date.now() - 7 * 86_400_000).toISOString();
  // PostgREST caps a set-returning RPC at 1000 rows — page it.
  const candidates: { deal_id: string; contact_id: string; event: string; at: string; value_cents: number | null }[] = [];
  for (let from = 0; from < 20_000; from += 1000) {
    const { data: rows, error } = await db.rpc("capi_funnel_events", { p_since: since }).range(from, from + 999);
    if (error) return { ...out, error: error.message };
    candidates.push(...((rows ?? []) as typeof candidates));
    if (!rows || rows.length < 1000) break;
  }
  if (candidates.length) {
    const ids = candidates.map((c) => `${c.event}:${c.deal_id}`);
    const known = new Set<string>();
    for (let i = 0; i < ids.length; i += 500) {
      const { data } = await db.from("meta_capi_events").select("event_id").in("event_id", ids.slice(i, i + 500));
      for (const k of data ?? []) known.add(k.event_id);
    }
    const fresh = candidates.filter((c) => !known.has(`${c.event}:${c.deal_id}`));
    if (fresh.length) {
      await db.from("meta_capi_events").upsert(fresh.map((c) => ({ event_id: `${c.event}:${c.deal_id}`, event_name: c.event, deal_id: c.deal_id, contact_id: c.contact_id, event_time: c.at, value_cents: c.value_cents, status: "pending" })), { onConflict: "event_id", ignoreDuplicates: true });
      out.queued = fresh.length;
    }
  }
  if (!capiConfigured()) return { ...out, error: "META_CAPI_TOKEN not configured — events queued, nothing sent" };

  // Send pending (oldest first), in batches of 100 (Meta's limit per request is 1000; keep payloads small).
  const { data: pending } = await db.from("meta_capi_events").select("event_id, event_name, deal_id, contact_id, event_time, value_cents, attempts").in("status", ["pending", "failed"]).lt("attempts", 5).order("event_time").limit(opts.max ?? 400);
  const list = pending ?? [];
  if (!list.length) return out;
  const contactIds = [...new Set(list.map((e) => e.contact_id).filter(Boolean))] as string[];
  const contacts = new Map<string, any>();
  for (let i = 0; i < contactIds.length; i += 300) {
    const { data } = await db.from("crm_contacts").select("id, name, first_name, last_name, emails, phones, attribution").in("id", contactIds.slice(i, i + 300));
    for (const c of data ?? []) contacts.set(c.id, c);
  }
  const { data: owners } = contactIds.length ? await db.from("camper_owners").select("contact_id, city, state, zip").in("contact_id", contactIds.slice(0, 500)) : { data: [] };
  const ownerByContact = new Map((owners ?? []).map((o) => [o.contact_id, o]));

  for (let i = 0; i < list.length; i += 100) {
    const chunk = list.slice(i, i + 100);
    const events: CapiEvent[] = [];
    const keysById = new Map<string, string[]>();
    for (const e of chunk) {
      // Meta rejects server events older than 7 days — anything older is history we can't backfill.
      if (Date.parse(e.event_time) < Date.now() - 6.9 * 86_400_000) { await db.from("meta_capi_events").update({ status: "skipped", response: { reason: "older than 7 days (Meta limit)" } }).eq("event_id", e.event_id); out.skipped++; continue; }
      const c = contacts.get(e.contact_id);
      if (!c) { await db.from("meta_capi_events").update({ status: "skipped", response: { reason: "no contact" } }).eq("event_id", e.event_id); out.skipped++; continue; }
      const { user_data, keys } = buildUserData(c, ownerByContact.get(e.contact_id) ?? null);
      if (!user_data.em && !user_data.ph && !user_data.fbc) { await db.from("meta_capi_events").update({ status: "skipped", response: { reason: "no match keys" }, match_keys: keys }).eq("event_id", e.event_id); out.skipped++; continue; }
      keysById.set(e.event_id, keys);
      const stage = e.event_name in STAGE_EVENT ? STAGE_EVENT[e.event_name] : { name: e.event_name, lead_stage: e.event_name.toLowerCase() };
      if (!stage) { await db.from("meta_capi_events").update({ status: "skipped", response: { reason: "pixel covers this event" } }).eq("event_id", e.event_id); out.skipped++; continue; }
      events.push({
        event_name: stage.name, event_time: Math.floor(Date.parse(e.event_time) / 1000), event_id: e.event_id, action_source: "website", event_source_url: sourceUrl(c.attribution), user_data,
        custom_data: {
          lead_event_source: "LPO Sales Engine", event_source: "crm", lead_stage: stage.lead_stage,
          ...(e.event_name === "Purchase" || e.event_name === "Deposit" ? { currency: "USD", value: Math.round(Number(e.value_cents ?? 0)) / 100 } : {}),
        },
      });
    }
    if (!events.length) continue;
    if (opts.dryRun) { out.sample = events[0]; continue; }
    try {
      const r = await sendBatch(events);
      const now = new Date().toISOString();
      if (r.ok) {
        for (const ev of events) await db.from("meta_capi_events").update({ status: "sent", sent_at: now, response: { events_received: r.body?.events_received, fbtrace_id: r.body?.fbtrace_id }, match_keys: keysById.get(ev.event_id) ?? [] }).eq("event_id", ev.event_id);
        out.sent += events.length;
      } else {
        for (const ev of events) await db.from("meta_capi_events").update({ status: "failed", attempts: (chunk.find((x) => x.event_id === ev.event_id)?.attempts ?? 0) + 1, response: r.body?.error ?? r.body, match_keys: keysById.get(ev.event_id) ?? [] }).eq("event_id", ev.event_id);
        out.failed += events.length;
        out.error = r.body?.error?.error_user_msg ?? r.body?.error?.message ?? `HTTP ${r.status}`;
      }
    } catch (e) {
      for (const ev of events) await db.from("meta_capi_events").update({ status: "failed", attempts: (chunk.find((x) => x.event_id === ev.event_id)?.attempts ?? 0) + 1, response: { error: e instanceof Error ? e.message : String(e) } }).eq("event_id", ev.event_id);
      out.failed += events.length;
      out.error = e instanceof Error ? e.message : String(e);
    }
  }
  return out;
}
