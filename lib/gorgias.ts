import type { SupabaseClient } from "@supabase/supabase-js";
import { envOptional } from "./env";
import { findContact, normEmail, processIntake, type IntakeSource } from "./intake";
import { setDealSourceByName } from "./deal-create";
import { callClaudeTool, logAiUsage } from "./ai";
import { getProfileByEmail } from "./klaviyo";

/**
 * Gorgias (team@ email) ↔ Sales Engine. docs/gorgias-integration.md.
 *
 *   - Tickets/messages mirror into gorgias_tickets / gorgias_messages
 *     (webhook → syncTicket; hourly reconcile walks updated tickets).
 *   - Every ticket is matched to a CRM contact + deal; each message lands on
 *     the deal timeline as an email activity; a customer message raises the
 *     same past-due "Reply" task the Gmail sync does.
 *   - Unmatched senders: a past camper owner (camper_owners) gets a contact
 *     + WON deal ("Existing customer"); anyone else goes through the
 *     'gorgias' intake engine and is routed like any new lead (Kyle 12/5).
 *   - Replies go out through Gorgias from team@ using the REP'S OWN API key
 *     (Vault: gorgias_key_<email>) so Gorgias shows the right agent; the
 *     account key (GORGIAS_API_USER / GORGIAS_API_KEY, Vercel) is for
 *     reading, setup and the reconcile.
 *
 * Rate limit: 40 requests / 20 s per key → one retry on 429 honouring
 * Retry-After, and the reconcile paces itself.
 */

export type GorgiasAuth = { user: string; key: string };
const INTERNAL_RE = /@lonepeakoverland\.com$/i;

export function gorgiasConfigured(): boolean {
  return !!(envOptional("GORGIAS_API_USER") && envOptional("GORGIAS_API_KEY"));
}
export function adminAuth(): GorgiasAuth {
  const user = envOptional("GORGIAS_API_USER"), key = envOptional("GORGIAS_API_KEY");
  if (!user || !key) throw new Error("Gorgias not configured (GORGIAS_API_USER / GORGIAS_API_KEY)");
  return { user, key };
}
export function gorgiasDomain(): string {
  return envOptional("GORGIAS_DOMAIN") ?? "lonepeakoverland.gorgias.com";
}

export class GorgiasError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

export async function gorgiasFetch<T = any>(path: string, init: RequestInit = {}, auth: GorgiasAuth = adminAuth(), retry = true): Promise<T> {
  const url = path.startsWith("http") ? path : `https://${gorgiasDomain()}/api${path.startsWith("/") ? "" : "/"}${path}`;
  const res = await fetch(url, {
    ...init,
    signal: init.signal ?? AbortSignal.timeout(20_000),
    headers: {
      Authorization: `Basic ${Buffer.from(`${auth.user}:${auth.key}`).toString("base64")}`,
      Accept: "application/json",
      ...(init.body ? { "Content-Type": "application/json" } : {}),
      ...(init.headers ?? {}),
    },
  });
  if (res.status === 429 && retry) {
    const wait = Math.min(Number(res.headers.get("retry-after") ?? 2) || 2, 8);
    await new Promise((r) => setTimeout(r, wait * 1000));
    return gorgiasFetch<T>(path, init, auth, false);
  }
  if (!res.ok) throw new GorgiasError(res.status, `Gorgias ${init.method ?? "GET"} ${path} → ${res.status} ${(await res.text().catch(() => "")).slice(0, 300)}`);
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

// ── Per-rep keys (Vault) ───────────────────────────────────────────────────────
const repSecretName = (email: string) => `gorgias_key_${email.toLowerCase()}`;
export async function setRepKey(db: SupabaseClient, email: string, key: string): Promise<void> {
  const { error } = await db.rpc("rep_secret_set", { p_name: repSecretName(email), p_value: key });
  if (error) throw new Error(`vault: ${error.message}`);
}
export async function deleteRepKey(db: SupabaseClient, email: string): Promise<void> {
  await db.rpc("rep_secret_delete", { p_name: repSecretName(email) });
}
export async function repAuth(db: SupabaseClient, email: string): Promise<GorgiasAuth | null> {
  const { data } = await db.rpc("rep_secret_get", { p_name: repSecretName(email) });
  return data ? { user: email, key: String(data) } : null;
}
/** The current user behind a key — proves the key works and tells us the agent id. */
export async function whoAmI(auth: GorgiasAuth): Promise<{ id: number; email: string; name: string | null }> {
  // /api/users/0 is Gorgias' alias for "the authenticated user".
  const u = await gorgiasFetch<any>("/users/0", {}, auth);
  return { id: u.id, email: u.email, name: u.name ?? null };
}

// ── Mirror ───────────────────────────────────────────────────────────────────
type GTicket = Record<string, any>;
type GMessage = Record<string, any>;

/** The messages list is PAGE-based (30 per page, meta.nb_pages / next_page), unlike tickets (cursor). */
async function listAllMessages(ticketId: number, auth?: GorgiasAuth): Promise<GMessage[]> {
  const out: GMessage[] = [];
  for (let page = 1; page <= 20; page++) {
    const res: any = await gorgiasFetch<any>(`/tickets/${ticketId}/messages?limit=100&page=${page}`, {}, auth);
    out.push(...(res.data ?? []));
    const pages = Number(res.meta?.nb_pages ?? 1);
    if (!res.meta?.next_page || page >= pages || !(res.data ?? []).length) break;
  }
  return out;
}

function customerEmails(t: GTicket): string[] {
  const c = t.customer ?? {};
  const set = new Set<string>();
  const add = (e: unknown) => { const n = normEmail(typeof e === "string" ? e : null); if (n && !INTERNAL_RE.test(n)) set.add(n); };
  add(c.email);
  for (const ch of c.channels ?? []) if (ch?.type === "email") add(ch.address);
  return [...set];
}

/**
 * Is this unknown sender a prospective customer? Cheap rules first (bots,
 * auto-replies, marketing senders), then Haiku on the subject + first message.
 * Only `customer_inquiry` becomes a deal; everything else is mirrored and
 * left for a rep to link by hand if they want it.
 */
export type TicketClass = "customer_inquiry" | "existing_customer_support" | "vendor_solicitation" | "automated_notification" | "spam" | "internal" | "other";
const BOT_LOCAL_RE = /^(no-?reply|noreply|donotreply|do-not-reply|notifications?|notify|alerts?|mailer(-daemon)?|newsletter|news|marketing|promo|offers?|pr|press|billing|accounts?|security|bounce|postmaster|hello|team|support|sales|info)(\b|[.+_-])/i;
export async function classifyTicket(db: SupabaseClient, t: GTicket, first: GMessage | null): Promise<{ cls: TicketClass; reason: string }> {
  const email = normEmail(t.customer?.email) ?? "";
  const local = email.split("@")[0] ?? "";
  const subject = String(t.subject ?? "");
  const body = String(first?.stripped_text ?? first?.body_text ?? "").trim();
  if (INTERNAL_RE.test(email)) return { cls: "internal", reason: "our domain" };
  if (/^(automatic reply|auto(matic)?[- ]?reply|out of office)/i.test(subject)) return { cls: "automated_notification", reason: "auto-reply subject" };
  if (BOT_LOCAL_RE.test(local)) return { cls: /^(hello|team|support|sales|info)/i.test(local) ? "vendor_solicitation" : "automated_notification", reason: `sender ${local}@` };
  if (!body && !subject) return { cls: "other", reason: "empty" };
  try {
    const call = await callClaudeTool({
      tier: "haiku",
      systemCached: "You triage emails arriving at team@ for Lone Peak Overland, a company that builds and sells truck campers (and accessories) to consumers. Decide what kind of sender this is. A customer_inquiry is a real person asking about buying, pricing, fit for their truck, demos, availability, financing, a build, or ordering. existing_customer_support is a real person who already owns a Lone Peak product and needs help (warranty, parts, install, damage, order status). vendor_solicitation is any business pitching services, partnerships, sponsorships, media, SEO, agencies, expos, suppliers, freight. automated_notification is a system or SaaS email (receipts, alerts, security, platform notices). spam is phishing / copyright-threat scams / bulk junk. Use `other` only when truly unclear.",
      user: `From: ${t.customer?.name ?? ""} <${email}>
Channel: ${t.channel ?? ""}
Subject: ${subject}

${body.slice(0, 2500)}`,
      maxTokens: 200,
      tool: {
        name: "triage_email",
        description: "Classify the sender of an inbound email.",
        input_schema: { type: "object", properties: { kind: { type: "string", enum: ["customer_inquiry", "existing_customer_support", "vendor_solicitation", "automated_notification", "spam", "other"] }, reason: { type: "string", description: "≤ 12 words" } }, required: ["kind", "reason"] },
      },
    });
    await logAiUsage(db, { dealId: null, task: "gorgias_triage", tier: "haiku", call }).catch(() => {});
    const k = call.input?.kind as TicketClass | undefined;
    return { cls: k ?? "other", reason: String(call.input?.reason ?? "").slice(0, 200) };
  } catch (e) {
    return { cls: "other", reason: `classifier failed: ${e instanceof Error ? e.message.slice(0, 80) : "error"}` };
  }
}

async function gorgiasSource(db: SupabaseClient): Promise<IntakeSource | null> {
  const { data } = await db.from("intake_sources").select("*").eq("adapter", "gorgias").eq("enabled", true).limit(1).maybeSingle();
  return (data as IntakeSource | null) ?? null;
}

/**
 * Decide who a ticket belongs to. Returns the contact/deal to attach and how
 * we got there. Creates records when Kyle's rules say so (see header).
 */
export async function matchTicket(db: SupabaseClient, t: GTicket, firstMessage: GMessage | null, opts: { backfill?: boolean } = {}): Promise<{ contactId: string | null; dealId: string | null; kind: string; cls?: TicketClass; clsReason?: string }> {
  const emails = customerEmails(t);
  if (emails.length === 0) return { contactId: null, dealId: null, kind: normEmail(t.customer?.email) ? "internal" : "none", cls: "internal" };

  // 1. Known contact → their open deal, else the latest one.
  for (const email of emails) {
    const contact = await findContact(db, email, null);
    if (contact) {
      const { data: deals } = await db.from("crm_deals").select("id, status").eq("contact_id", contact.id).order("updated_at", { ascending: false }).limit(5);
      const deal = (deals ?? []).find((d) => d.status === "open") ?? (deals ?? [])[0] ?? null;
      return { contactId: contact.id, dealId: deal?.id ?? null, kind: "contact" };
    }
  }

  const name = (t.customer?.name ?? [t.customer?.firstname, t.customer?.lastname].filter(Boolean).join(" ") ?? "").trim() || emails[0].split("@")[0];

  // 1b. Same person, different address: Klaviyo usually knows the phone behind
  //     an email, and our contacts are keyed by phone too. Noel Baluyot
  //     (12/17) wrote from his yahoo while his won deal lived under his gmail —
  //     the email-only lookup created a duplicate deal and a cold drip
  //     enrolled him. Match by phone, remember the new email on the contact,
  //     and attach to their deal instead.
  for (const email of emails) {
    const profile = await getProfileByEmail(email).catch(() => null);
    const phone = profile?.phoneNumber?.trim();
    if (!phone) continue;
    const contact = await findContact(db, null, phone);
    if (!contact) continue;
    const { data: full } = await db.from("crm_contacts").select("emails").eq("id", contact.id).maybeSingle();
    const have = ((full?.emails as any[]) ?? []).map((e) => String(e?.value ?? "").toLowerCase());
    if (!have.includes(email)) {
      await db.from("crm_contacts").update({ emails: [...((full?.emails as any[]) ?? []), { value: email, primary: have.length === 0, label: "gorgias" }], updated_at: new Date().toISOString() }).eq("id", contact.id);
    }
    const { data: deals } = await db.from("crm_deals").select("id, status").eq("contact_id", contact.id).order("updated_at", { ascending: false }).limit(5);
    const deal = (deals ?? []).find((d) => d.status === "open") ?? (deals ?? [])[0] ?? null;
    if (deal?.id) await db.from("crm_activities").insert({ deal_id: deal.id, contact_id: contact.id, type: "system", actor: "gorgias", subject: `📧 ${email} added — matched by phone`, body: `A team@ email from ${email} was matched to this contact through the phone number on their Klaviyo profile (${phone}); the address is now on the contact.`, occurred_at: new Date().toISOString() });
    return { contactId: contact.id, dealId: deal?.id ?? null, kind: "contact_by_phone" };
  }

  // 2. A camper owner from before the Sales Engine → contact + WON deal (they're a customer).
  const { data: owner } = await db.from("camper_owners").select("id, name, email, phone, camper_order_name, camper_order_at, contact_id").in("email", emails).order("camper_order_at", { ascending: false }).limit(1).maybeSingle();
  if (owner) {
    const [first, ...rest] = (owner.name ?? name).split(/\s+/);
    const { data: contact } = await db.from("crm_contacts").insert({
      name: owner.name ?? name, first_name: first || null, last_name: rest.join(" ") || null,
      emails: [{ value: emails[0], primary: true }],
      phones: owner.phone ? [{ value: owner.phone, e164: owner.phone, primary: true }] : [],
      source: "Existing customer",
    }).select("id").single();
    if (contact) {
      const { data: deal } = await db.from("crm_deals").insert({
        title: `Customer - ${owner.name ?? name}`, contact_id: contact.id, status: "won",
        won_at: owner.camper_order_at ?? new Date().toISOString(), owner_pipedrive_id: null,
        custom: { existing_customer: true, camper_order: owner.camper_order_name ?? null },
      }).select("id").single();
      if (deal) await setDealSourceByName(db, deal.id, "Existing customer").catch(() => {});
      await db.from("camper_owners").update({ contact_id: contact.id }).eq("id", owner.id);
      return { contactId: contact.id, dealId: deal?.id ?? null, kind: "existing_customer" };
    }
  }

  // 3. Anyone else who wrote to us: classify first — only a real customer
  //    inquiry becomes a deal (routed like any new lead). Vendors, bots, spam
  //    and support mail from unknown people are mirrored but left unlinked.
  //    Backfilled history never creates deals. Agent-started threads to an
  //    unknown address are left for a rep to decide.
  if (firstMessage && !firstMessage.from_agent) {
    const { cls, reason } = await classifyTicket(db, t, firstMessage);
    if (cls !== "customer_inquiry" || opts.backfill) return { contactId: null, dealId: null, kind: "none", cls, clsReason: reason };
    const src = await gorgiasSource(db);
    if (src) {
      const r = await processIntake(db, src, {
        externalId: `ticket:${t.id}`, email: emails[0], name,
        note: [t.subject ? `Subject: ${t.subject}` : null, (firstMessage.stripped_text ?? firstMessage.body_text ?? "").trim().slice(0, 1500)].filter(Boolean).join("\n\n"),
        occurredAt: t.created_datetime ?? null,
        meta: { gorgias_ticket_id: t.id, channel: t.channel },
      });
      if (r.dealId) {
        const { data: d } = await db.from("crm_deals").select("contact_id").eq("id", r.dealId).maybeSingle();
        return { contactId: d?.contact_id ?? null, dealId: r.dealId, kind: "intake", cls, clsReason: reason };
      }
      // DNC / skipped: still try to attach to the contact for history.
      const contact = await findContact(db, emails[0], null);
      if (contact) return { contactId: contact.id, dealId: null, kind: "contact", cls, clsReason: reason };
    }
    return { contactId: null, dealId: null, kind: "none", cls, clsReason: reason };
  }
  return { contactId: null, dealId: null, kind: "none" };
}

const str = (v: unknown, n = 2000) => (typeof v === "string" ? v.slice(0, n) : null);
const iso = (v: unknown) => (typeof v === "string" && Number.isFinite(Date.parse(v)) ? new Date(v).toISOString() : null);

export class TicketBusy extends Error { constructor(id: number) { super(`ticket ${id} is being synced by another worker`); } }

/** Pull one ticket + all its messages, mirror it, link it, write timeline rows. One worker per ticket at a time (60 s lease). */
export async function syncTicket(db: SupabaseClient, ticketId: number, opts: { auth?: GorgiasAuth; relink?: boolean; backfill?: boolean } = {}): Promise<{ ticketId: number; dealId: string | null; contactId: string | null; kind: string; newMessages: number }> {
  const { data: claimed } = await db.rpc("gorgias_claim_ticket", { p_ticket: ticketId });
  if (claimed === false) throw new TicketBusy(ticketId);
  try {
    return await syncTicketInner(db, ticketId, opts);
  } finally {
    await db.rpc("gorgias_release_ticket", { p_ticket: ticketId }).then(() => {}, () => {});
  }
}
async function syncTicketInner(db: SupabaseClient, ticketId: number, opts: { auth?: GorgiasAuth; relink?: boolean; backfill?: boolean }): Promise<{ ticketId: number; dealId: string | null; contactId: string | null; kind: string; newMessages: number }> {
  const [t, messages] = await Promise.all([gorgiasFetch<GTicket>(`/tickets/${ticketId}`, {}, opts.auth), listAllMessages(ticketId, opts.auth)]);
  messages.sort((a, b) => String(a.created_datetime ?? "").localeCompare(String(b.created_datetime ?? "")));
  const customerMsgs = messages.filter((m) => !m.from_agent && m.public !== false);
  const agentMsgs = messages.filter((m) => m.from_agent && m.public !== false);
  const last = messages[messages.length - 1];

  // Existing link wins unless asked to relink (a rep moved it) — matching only runs for new tickets.
  const { data: existing } = await db.from("gorgias_tickets").select("contact_id, deal_id, match_kind, ai_class, ai_reason").eq("id", ticketId).maybeSingle();
  let link: { contactId: string | null; dealId: string | null; kind: string; cls?: TicketClass; clsReason?: string } =
    existing && existing.match_kind && !opts.relink
      ? { contactId: existing.contact_id, dealId: existing.deal_id, kind: existing.match_kind, cls: (existing.ai_class as TicketClass) ?? undefined, clsReason: existing.ai_reason ?? undefined }
      : await matchTicket(db, t, messages[0] ?? null, { backfill: opts.backfill });
  // A ticket linked to a contact that since gained a deal: adopt it.
  if (link.contactId && !link.dealId) {
    const { data: d } = await db.from("crm_deals").select("id").eq("contact_id", link.contactId).order("status", { ascending: true }).order("updated_at", { ascending: false }).limit(1).maybeSingle();
    if (d) link = { ...link, dealId: d.id };
  }

  await db.from("gorgias_tickets").upsert({
    id: t.id, subject: str(t.subject, 998), status: t.status ?? null, channel: t.channel ?? null, via: t.via ?? null, priority: t.priority ?? null,
    customer_id: t.customer?.id ?? null, customer_email: normEmail(t.customer?.email) ?? null,
    customer_name: str(t.customer?.name, 200) ?? ([t.customer?.firstname, t.customer?.lastname].filter(Boolean).join(" ") || null),
    assignee_email: t.assignee_user?.email ?? null, assignee_name: t.assignee_user?.name ?? null,
    tags: (t.tags ?? []).map((x: any) => x?.name).filter(Boolean), external_id: str(t.external_id, 255),
    messages_count: messages.length, excerpt: str(last?.stripped_text ?? last?.body_text ?? t.excerpt, 200),
    last_message_at: iso(t.last_message_datetime) ?? iso(last?.created_datetime),
    last_received_at: iso(customerMsgs[customerMsgs.length - 1]?.created_datetime) ?? iso(t.last_received_message_datetime),
    last_sent_at: iso(agentMsgs[agentMsgs.length - 1]?.created_datetime),
    created_at: iso(t.created_datetime), updated_at: iso(t.updated_datetime), closed_at: iso(t.closed_datetime),
    contact_id: link.contactId, deal_id: link.dealId, match_kind: link.kind, trashed: !!t.trashed_datetime,
    ai_class: link.cls ?? existing?.ai_class ?? null, ai_reason: link.clsReason ?? existing?.ai_reason ?? null,
    raw: { customer: t.customer ?? null, assignee_team: t.assignee_team ?? null, meta: t.meta ?? null }, synced_at: new Date().toISOString(),
  }, { onConflict: "id" });

  // Messages + timeline rows (idempotent on pd_key gorgias:<message id>).
  const { data: known } = await db.from("gorgias_messages").select("id, activity_id").eq("ticket_id", ticketId);
  const knownById = new Map((known ?? []).map((k) => [Number(k.id), k.activity_id]));
  let newMessages = 0;
  for (const m of messages) {
    if (m.deleted_datetime) continue;
    const isNote = m.public === false || m.channel === "internal-note";
    const senderEmail = normEmail(m.sender?.email) ?? null;
    let activityId: string | null = knownById.get(Number(m.id)) ?? null;
    if (!activityId && (link.dealId || link.contactId)) {
      const text = (m.stripped_text ?? m.body_text ?? "").trim() || (m.attachments?.length ? "📎 attachment" : "(no text)");
      const { data: act } = await db.from("crm_activities").upsert({
        pd_key: `gorgias:${m.id}`, deal_id: link.dealId, contact_id: link.contactId,
        type: isNote ? "note" : "email",
        subject: isNote ? `🗒 Gorgias note${m.sender?.name ? ` — ${m.sender.name}` : ""}` : `${m.from_agent ? "📤" : "📥"} ${str(m.subject ?? t.subject, 300) || "(no subject)"}`,
        body: text.slice(0, 50_000),
        actor: m.from_agent ? senderEmail ?? "gorgias" : senderEmail ?? "customer",
        occurred_at: iso(m.created_datetime) ?? new Date().toISOString(),
        meta: { gorgias: true, ticket_id: t.id, message_id: m.id, direction: m.from_agent ? "outbound" : "inbound", mailbox: "team@", internal: isNote, channel: m.channel ?? null, attachments: (m.attachments ?? []).length },
      }, { onConflict: "pd_key" }).select("id").maybeSingle();
      activityId = act?.id ?? null;
    }
    if (!knownById.has(Number(m.id))) newMessages++;
    await db.from("gorgias_messages").upsert({
      id: m.id, ticket_id: t.id, from_agent: !!m.from_agent, public: m.public !== false, channel: m.channel ?? null, via: m.via ?? null,
      sender_email: senderEmail, sender_name: str(m.sender?.name, 200), sender_user_email: m.from_agent ? senderEmail : null,
      receiver_email: normEmail(m.receiver?.email) ?? null, subject: str(m.subject, 998),
      body_text: str(m.stripped_text ?? m.body_text, 100_000), body_html: str(m.body_html, 200_000),
      attachments: m.attachments ?? null, source: m.source ?? null,
      created_at: iso(m.created_datetime), sent_at: iso(m.sent_datetime), failed_at: iso(m.failed_datetime),
      activity_id: activityId, synced_at: new Date().toISOString(),
    }, { onConflict: "id" });
  }

  // Reply reminder, same contract as the Gmail sync: one OPEN task per contact
  // for mailbox 'gorgias', stamped at the customer's message time (past-due →
  // surfaces on the owner's deal page / calendar / bell); an agent reply resolves it.
  if (link.contactId) {
    const lastIn = customerMsgs[customerMsgs.length - 1], lastOut = agentMsgs[agentMsgs.length - 1];
    const owes = t.status === "open" && lastIn && (!lastOut || String(lastIn.created_datetime) > String(lastOut.created_datetime));
    const { data: openTask } = await db.from("crm_activities").select("id").eq("type", "task").eq("meta->>inbound_email", "true").eq("meta->>mailbox", "gorgias").eq("contact_id", link.contactId).is("done_at", null).limit(1).maybeSingle();
    if (owes) {
      let owner: string | null = null;
      if (link.dealId) {
        const { data: d } = await db.from("crm_deals").select("owner_email, owner_pipedrive_id, reps:owner_pipedrive_id(email)").eq("id", link.dealId).maybeSingle();
        owner = (d as any)?.owner_email ?? (d as any)?.reps?.email ?? null;
      }
      const row = {
        deal_id: link.dealId, contact_id: link.contactId, type: "task", subject: `✉️ Reply — team@ email from ${t.customer?.name || t.customer?.email || "customer"}`,
        body: str(lastIn.stripped_text ?? lastIn.body_text, 500), actor: owner ?? t.assignee_user?.email ?? "team@lonepeakoverland.com",
        due_at: iso(lastIn.created_datetime) ?? new Date().toISOString(), occurred_at: iso(lastIn.created_datetime) ?? new Date().toISOString(),
        meta: { inbound_email: true, mailbox: "gorgias", ticket_id: t.id, reply_to: normEmail(t.customer?.email) },
      };
      if (openTask) await db.from("crm_activities").update(row).eq("id", openTask.id);
      else await db.from("crm_activities").insert(row);
    } else if (openTask) {
      await db.from("crm_activities").update({ done_at: iso(lastOut?.created_datetime) ?? new Date().toISOString() }).eq("id", openTask.id);
    }
  }

  return { ticketId: t.id, dealId: link.dealId, contactId: link.contactId, kind: link.kind, newMessages };
}

/** Walk tickets updated since `since` (newest first) and sync each. Paced for the 40/20s limit. */
export async function reconcile(db: SupabaseClient, opts: { since: string; deadlineMs?: number; max?: number }): Promise<{ checked: number; synced: number; errors: string[] }> {
  const deadline = opts.deadlineMs ?? Date.now() + 90_000;
  const out = { checked: 0, synced: 0, errors: [] as string[] };
  const { data: st } = await db.from("gorgias_settings").select("setup_at").eq("id", true).maybeSingle();
  const setupAt = st?.setup_at ? Date.parse(st.setup_at) : 0;
  let cursor: string | null = null;
  outer: for (let page = 0; page < 20; page++) {
    const res: any = await gorgiasFetch<any>(`/tickets?order_by=updated_datetime:desc&limit=50${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`);
    for (const t of res.data ?? []) {
      if ((t.updated_datetime ?? "") < opts.since) break outer;
      out.checked++;
      const { data: mine } = await db.from("gorgias_tickets").select("updated_at, messages_count, match_kind").eq("id", t.id).maybeSingle();
      // Unchanged since we last mirrored it → skip (compare instants; Postgres renders +00:00, Gorgias Z). An unlinked ticket always re-syncs so it gets triaged.
      if (mine?.match_kind && mine.updated_at && Date.parse(mine.updated_at) === Date.parse(t.updated_datetime) && mine.messages_count === t.messages_count) continue;
      try { await syncTicket(db, t.id, { backfill: Date.parse(t.created_datetime ?? "") < setupAt }); out.synced++; } catch (e) { out.errors.push(`${t.id}: ${e instanceof Error ? e.message : String(e)}`); }
      if (Date.now() > deadline || (opts.max && out.synced >= opts.max)) break outer;
      await new Promise((r) => setTimeout(r, 700));
    }
    cursor = res.meta?.next_cursor ?? null;
    if (!cursor) break;
  }
  await db.from("gorgias_settings").update({ last_reconcile_at: new Date().toISOString(), updated_at: new Date().toISOString() }).eq("id", true);
  return out;
}

// ── Setup: discover mailboxes, create the HTTP integrations (webhooks) ────────
const TRIGGERS = ["ticket-created", "ticket-message-created", "ticket-updated"] as const;

export async function setupIntegrations(db: SupabaseClient, baseUrl: string): Promise<{ mailboxes: any[]; created: { trigger: string; id: number | null; error?: string }[]; me: any }> {
  const me = await whoAmI(adminAuth());
  // Webhook secret lives in Vault; created once, reused on re-setup.
  let { data: secret } = await db.rpc("rep_secret_get", { p_name: "gorgias_webhook_secret" });
  if (!secret) {
    secret = [...crypto.getRandomValues(new Uint8Array(32))].map((b) => b.toString(16).padStart(2, "0")).join("");
    await db.rpc("rep_secret_set", { p_name: "gorgias_webhook_secret", p_value: secret });
  }
  const all: any[] = [];
  let cursor: string | null = null;
  for (let i = 0; i < 5; i++) {
    const page: any = await gorgiasFetch<any>(`/integrations?limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`);
    all.push(...(page.data ?? []));
    cursor = page.meta?.next_cursor ?? null;
    if (!cursor) break;
  }
  const emailish = all.filter((i) => ["email", "gmail", "outlook", "email-forwarding"].includes(String(i.type)));
  const mailboxes = emailish.map((i) => ({ integration_id: i.id, name: i.name, type: i.type, address: findAddress(i) }));
  const ours = all.filter((i) => i.type === "http" && String(i.name ?? "").startsWith("LPO Sales Engine"));
  const created: { trigger: string; id: number | null; error?: string }[] = [];
  for (const trig of TRIGGERS) {
    const name = `LPO Sales Engine — ${trig}`;
    const body = {
      name, type: "http",
      http: {
        url: `${baseUrl}/api/webhooks/gorgias?event=${trig}`, method: "POST",
        request_content_type: "application/json", response_content_type: "application/json",
        headers: { Authorization: `Bearer ${secret}` },
        form: { event: trig, ticket_id: "{{ticket.id}}", customer_email: "{{ticket.customer.email}}" },
        triggers: { [trig]: true },
      },
    };
    const existing = ours.find((i) => i.name === name);
    try {
      const r = existing
        ? await gorgiasFetch<any>(`/integrations/${existing.id}`, { method: "PUT", body: JSON.stringify(body) })
        : await gorgiasFetch<any>(`/integrations`, { method: "POST", body: JSON.stringify(body) });
      created.push({ trigger: trig, id: r?.id ?? existing?.id ?? null });
    } catch (e) {
      created.push({ trigger: trig, id: existing?.id ?? null, error: e instanceof Error ? e.message : String(e) });
    }
  }
  const team = mailboxes.find((m) => /^team@/i.test(m.address ?? "")) ?? mailboxes[0] ?? null;
  await db.from("gorgias_settings").update({
    mailboxes, http_integration_ids: created.map((c) => c.id).filter(Boolean),
    reply_integration_id: team?.integration_id ?? null, reply_from_address: team?.address ?? null,
    setup_at: new Date().toISOString(), updated_at: new Date().toISOString(),
  }).eq("id", true);
  return { mailboxes, created, me };
}
function findAddress(i: any): string | null {
  const s = JSON.stringify(i);
  const m = s.match(/[a-z0-9._%+-]+@lonepeakoverland\.com/i);
  return m ? m[0].toLowerCase() : null;
}

export async function webhookSecret(db: SupabaseClient): Promise<string | null> {
  const { data } = await db.rpc("rep_secret_get", { p_name: "gorgias_webhook_secret" });
  return data ? String(data) : null;
}

// ── Actions (Phase 2 surface, built with Phase 1 so the inbox is useful day one)
export async function replyToTicket(db: SupabaseClient, a: { ticketId: number; repEmail: string; bodyText: string; bodyHtml?: string | null; internal?: boolean; attachments?: { url: string; name: string; content_type: string; size?: number }[]; close?: boolean }): Promise<{ messageId: number | null; asAgent: string }> {
  const auth = (await repAuth(db, a.repEmail)) ?? adminAuth();
  const { data: s } = await db.from("gorgias_settings").select("reply_integration_id, reply_from_address").eq("id", true).maybeSingle();
  const { data: t } = await db.from("gorgias_tickets").select("customer_email, customer_name, subject").eq("id", a.ticketId).maybeSingle();
  const text = a.bodyText.trim();
  const html = a.bodyHtml ?? text.split(/\n{2,}/).map((p) => `<p>${p.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/\n/g, "<br>")}</p>`).join("");
  const body: Record<string, unknown> = a.internal
    ? { channel: "internal-note", via: "api", from_agent: true, public: false, body_text: text, body_html: html, sender: { email: auth.user } }
    : {
        channel: "email", via: "api", from_agent: true, public: true, body_text: text, body_html: html, subject: t?.subject ?? undefined,
        sender: { email: auth.user }, receiver: t?.customer_email ? { email: t.customer_email, name: t.customer_name ?? undefined } : undefined,
        source: { type: "email", from: { address: s?.reply_from_address ?? "team@lonepeakoverland.com", name: "Lone Peak Overland" }, to: t?.customer_email ? [{ address: t.customer_email, name: t.customer_name ?? undefined }] : [] },
        integration_id: s?.reply_integration_id ?? undefined,
        attachments: a.attachments?.length ? a.attachments : undefined,
      };
  const r = await gorgiasFetch<any>(`/tickets/${a.ticketId}/messages`, { method: "POST", body: JSON.stringify(body) }, auth);
  if (a.close) await gorgiasFetch(`/tickets/${a.ticketId}`, { method: "PUT", body: JSON.stringify({ status: "closed" }) }, auth).catch(() => {});
  await syncTicket(db, a.ticketId, { auth }).catch(() => {});
  return { messageId: r?.id ?? null, asAgent: auth.user };
}

export async function updateTicket(db: SupabaseClient, ticketId: number, patch: { status?: "open" | "closed"; assigneeUserId?: number | null }, repEmail?: string | null): Promise<void> {
  const auth = (repEmail && (await repAuth(db, repEmail))) || adminAuth();
  const body: Record<string, unknown> = {};
  if (patch.status) body.status = patch.status;
  if (patch.assigneeUserId !== undefined) body.assignee_user = patch.assigneeUserId == null ? null : { id: patch.assigneeUserId };
  await gorgiasFetch(`/tickets/${ticketId}`, { method: "PUT", body: JSON.stringify(body) }, auth);
  await syncTicket(db, ticketId, { auth }).catch(() => {});
}

/** A rep points a ticket at a deal (or clears it). Rewrites the timeline rows to follow. */
export async function linkTicketToDeal(db: SupabaseClient, ticketId: number, dealId: string | null): Promise<void> {
  let contactId: string | null = null;
  if (dealId) {
    const { data: d } = await db.from("crm_deals").select("contact_id").eq("id", dealId).maybeSingle();
    contactId = d?.contact_id ?? null;
  }
  await db.from("gorgias_tickets").update({ deal_id: dealId, contact_id: contactId, match_kind: dealId ? "manual" : "none" }).eq("id", ticketId);
  await db.from("crm_activities").update({ deal_id: dealId, contact_id: contactId }).eq("meta->>ticket_id", String(ticketId)).eq("meta->>gorgias", "true");
  if (dealId) await syncTicket(db, ticketId).catch(() => {});
}
