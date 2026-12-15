import type { SupabaseClient } from "@supabase/supabase-js";
import { createDealFromEmail, createDealFromPhone, setDealSourceByName } from "./deal-create";
import { enqueuePdSync } from "./pd-sync";
import { updateDealStage } from "./pipedrive";

/**
 * Intake Engine — the native "INTAKE ENGINE" sub-zap. Every funnel adapter
 * (abandoned cart poller, Typeform webhook, Klaviyo automations) normalizes
 * its trigger into an IntakePayload and calls processIntake with its
 * configured source. Behavior is entirely config-driven (Settings):
 *
 *  - existing OPEN deal   → funnel-touch note on the original deal (re-heats:
 *    the note bumps last_activity, so Sprint Lists / recency see it)
 *  - existing CLOSED deal → note + REOPEN + round-robin assign
 *  - no deal              → create via createDealFromEmail (round-robin owner,
 *    title template, source label; payload phone skips Klaviyo enrichment)
 *
 * Idempotent by (source, externalId). Every outcome logs to intake_events
 * so migration counts reconcile against Zapier.
 */

export interface IntakeSource {
  id: string;
  channel_id: number | null;
  label: string;
  adapter: string;
  enabled: boolean;
  config: {
    sku_contains?: string;
    min_total_cents?: number; // abandoned-cart: also qualify carts ≥ this total (OR with sku_contains)
    delay_minutes?: number;
    title_template?: string;
    enrich_phone?: boolean;
    on_existing_open?: "note" | "new_deal" | "skip";
    on_existing_closed?: "reopen_assign" | "new_deal" | "note" | "skip";
    source_name?: string;
    title_marker?: string; // appended to created titles while parallel-running vs Zapier ("" = off)
    write_pipedrive?: boolean; // false = pure native (app only); default true until cutover
    owner_pool?: { pipedrive_id: number; name?: string; enabled: boolean }[];
    fallback_owner_pipedrive_id?: number; // roster empty → this owner (Zap parity: Gabi)
    pipedrive_stage_id?: number; // default stage by Pipedrive id
    crm_stage_id?: string; // default stage by mirror uuid — wins over pipedrive_stage_id (needed for native stages with no PD id)
    notify_owner?: boolean;
    // Hot List Import / recovery-style engines:
    reopen_keep_previous_owner?: boolean; // reopen → the deal's previous owner (not round-robin)
    reopen_to_default_stage?: boolean; // reopen → move into this engine's default stage
    // Reopen guards (Kyle 10/27 — marketing-signal engines kept reopening
    // competitor-purchase deals days after reps closed them): a closed deal
    // whose lost reason starts with one of these is never reopened by this
    // engine, nor one lost fewer than N days ago, nor a won deal when set.
    // The engine leaves a quiet note on the closed deal instead.
    never_reopen_reasons?: string[];
    reopen_min_days_lost?: number;
    never_reopen_won?: boolean;
    recovery?: { window_days?: number; click_hours?: number; distinct_hours?: number; per_sweep?: number };
    // web_form engines (website forms → POST /api/webhooks/web-form):
    form_key?: string; // the `form` value the page sends; one engine per form
    subscribe_list_id?: string; // Klaviyo list every submitter is subscribed to ("" = don't)
    subscribe_list_name?: string;
    // Pool pickup (Kyle 12/11): when this engine's signal lands on an open deal
    // that nobody owns (released to the pool), assign it to a rep via the
    // engine's rotation instead of leaving a note nobody sees. Defaults to true
    // for lead-intent engines (forms, bookings, email, carts, saved builds…)
    // and false for passive marketing signals (Engaged CAI segments, hot list).
    pool_assign_on_touch?: boolean;
  };
}
const PASSIVE_ADAPTERS = new Set(["klaviyo_segment", "hotlist_recovery", "trailhub_raffle"]);
export function assignsPoolOnTouch(source: IntakeSource): boolean {
  return source.config.pool_assign_on_touch ?? !PASSIVE_ADAPTERS.has(source.adapter);
}

export interface IntakePayload {
  externalId?: string | null;
  email?: string | null;
  phone?: string | null;
  name?: string | null;
  valueCents?: number | null;
  link?: string | null;
  note?: string | null; // intake notes (e.g. Zap notes_summary) — lands on the deal timeline
  occurredAt?: string | null; // when the EVENT happened (cart abandoned, list joined) — notes timeline-place here
  meta?: Record<string, unknown>;
}

/** Event time for timeline placement — never in the future, fallback now. */
function eventTime(payload: IntakePayload): string {
  const t = payload.occurredAt ? Date.parse(payload.occurredAt) : NaN;
  return Number.isFinite(t) && t < Date.now() ? new Date(t).toISOString() : new Date().toISOString();
}

export interface IntakeResult {
  action: "created" | "noted" | "reopened" | "skipped" | "error" | "assigned";
  dealId?: string | null;
  detail?: string;
}

/**
 * Claim a fresh Hot List Import deal for the engine that actually owns the
 * signal. Only fires on: a non-recovery engine with a source_name, hitting an
 * OPEN deal titled/sourced "Hot List Import" created within 48h. Older
 * recovery deals may carry real history — never touched.
 */
async function maybeClaimRecoveryDeal(
  db: SupabaseClient,
  source: IntakeSource,
  open: { id: string; title: string | null; pipedrive_deal_id: number | null },
  payload: IntakePayload,
  email: string | null,
  contactId: string,
  writePd: boolean
): Promise<boolean> {
  try {
    const engineSourceName = source.config.source_name;
    if (!engineSourceName || source.adapter === "hotlist_recovery") return false;
    if (!/^hot list import\b/i.test((open.title ?? "").trim())) return false;
    const { data: d } = await db
      .from("crm_deals")
      .select("id, created_at, deal_sources ( name )")
      .eq("id", open.id)
      .maybeSingle();
    if (!d) return false;
    if (Date.now() - Date.parse((d as any).created_at) > 48 * 3600_000) return false;
    if (!/hot list import/i.test((d as any).deal_sources?.name ?? "")) return false;

    const name = payload.name?.trim() || (email ? email.split("@")[0] : payload.phone ?? "");
    let title = (source.config.title_template ?? `${source.label} - {name}`)
      .replace("{label}", source.label)
      .replace("{external_id}", payload.externalId ?? "")
      .replace("{email}", email ?? "")
      .replace("{name}", name)
      .replace(/\s+/g, " ")
      .trim();
    if (source.config.title_marker) title = `${title} ${source.config.title_marker}`.trim();

    await db.from("crm_deals").update({ title }).eq("id", open.id);
    await setDealSourceByName(db, open.id, engineSourceName);
    await db.from("crm_activities").insert({
      deal_id: open.id,
      contact_id: contactId,
      type: "system",
      subject: `⚡ Claimed by ${source.label}`,
      body: `Hot List Import created this deal moments before the ${source.label} event arrived — retitled and re-sourced for correct attribution.`,
      actor: "intake",
      occurred_at: new Date().toISOString(),
    });
    if (writePd && open.pipedrive_deal_id) {
      await enqueuePdSync(db, "deal_update", { dealId: open.pipedrive_deal_id, fields: { title } });
    }
    return true;
  } catch (e) {
    console.error("recovery claim failed", e);
    return false;
  }
}

/** Per-engine round-robin over the enabled pool reps (fallback owner when empty). */
export async function nextIntakeOwner(db: SupabaseClient, source: IntakeSource): Promise<number | null> {
  let pool = (source.config.owner_pool ?? []).filter((p) => p.enabled && p.pipedrive_id);
  if (pool.length === 0) return source.config.fallback_owner_pipedrive_id ?? null;
  // Away (PTO / sick) reps are skipped — one switch instead of per-engine
  // pool toggles (Kyle 12/4). If everyone is away, fall back to the full pool.
  try {
    const { awayRepIds, getRoutingConfig, latestShares, pickWeightedOwner } = await import("./routing-weights");
    const away = await awayRepIds(db);
    if (away.size) {
      const { data: reps } = await db.from("reps").select("id, pipedrive_user_id").in("id", [...away]);
      const awayPd = new Set((reps ?? []).map((r: any) => r.pipedrive_user_id));
      const present = pool.filter((p) => !awayPd.has(p.pipedrive_id));
      if (present.length) pool = present;
    }
    // Weighted routing (preview off by default): shares from the nightly
    // computation, applied as a smooth weighted round-robin per engine.
    const cfg = await getRoutingConfig(db);
    // Hot List Import stays on plain round-robin — its deals are excluded from
    // the shares too (Kyle 12/4: many aren't real leads).
    if (cfg.enabled && source.adapter !== "hotlist_recovery") {
      const shares = await latestShares(db);
      if (shares.size) return pickWeightedOwner(db, `wrr:intake:${source.id}`, pool, shares);
    }
  } catch (e) {
    console.error("routing: away/weighted lookup failed, falling back to equal rotation", e);
  }
  const key = `rr:intake:${source.id}`;
  const { data } = await db.from("crm_sync_state").select("value").eq("key", key).maybeSingle();
  const idx = Number((data?.value as any)?.idx ?? -1);
  const next = (idx + 1) % pool.length;
  await db.from("crm_sync_state").upsert(
    { key, value: { idx: next }, updated_at: new Date().toISOString() },
    { onConflict: "key" }
  );
  return pool[next].pipedrive_id;
}

export function normEmail(e: string | null | undefined): string | null {
  const s = e?.trim().toLowerCase();
  return s && s.includes("@") ? s : null;
}

export function normPhone(p: string | null | undefined): string | null {
  if (!p) return null;
  const digits = p.replace(/\D/g, "");
  if (digits.length === 10) return `+1${digits}`;
  if (digits.length === 11 && digits.startsWith("1")) return `+${digits}`;
  return digits.length > 7 ? `+${digits}` : null;
}

export async function findContact(db: SupabaseClient, email: string | null, phone: string | null) {
  if (email) {
    const { data } = await db
      .from("crm_contacts")
      .select("id, name, dnc")
      .filter("emails", "cs", JSON.stringify([{ value: email }]))
      .limit(1)
      .maybeSingle();
    if (data) return data;
  }
  if (phone) {
    const { data } = await db
      .from("crm_contacts")
      .select("id, name, dnc")
      .filter("phones", "cs", JSON.stringify([{ e164: phone }]))
      .limit(1)
      .maybeSingle();
    if (data) return data;
  }
  return null;
}

/**
 * Pure-native creation: contact + deal straight into the app, Pipedrive never
 * touched. Used when the engine's write_pipedrive toggle is off — and as the
 * fallback when Pipedrive is down, so lead capture never depends on PD.
 */
async function createDealNative(
  db: SupabaseClient,
  source: IntakeSource,
  args: { email: string | null; phone: string | null; name: string; title: string; owner: number | null; valueCents: number | null }
): Promise<{ crmDealId: string | null }> {
  let contact = await findContact(db, args.email, args.phone);
  if (!contact) {
    const [first, ...rest] = args.name.split(/\s+/);
    const { data: created } = await db
      .from("crm_contacts")
      .insert({
        name: args.name,
        first_name: first || null,
        last_name: rest.join(" ") || null,
        emails: args.email ? [{ value: args.email, primary: true }] : [],
        phones: args.phone ? [{ value: args.phone, e164: args.phone, primary: true }] : [],
        source: source.label,
      })
      .select("id, name, dnc")
      .single();
    contact = created;
  } else if (args.phone) {
    // Fill a missing phone on the existing contact.
    const { data: full } = await db.from("crm_contacts").select("id, phones").eq("id", contact.id).maybeSingle();
    const phones = ((full?.phones as any[]) ?? []);
    if (!phones.some((p) => p.e164 || p.value)) {
      await db
        .from("crm_contacts")
        .update({ phones: [{ value: args.phone, e164: args.phone, primary: true }], updated_at: new Date().toISOString() })
        .eq("id", contact.id);
    }
  }
  if (!contact) return { crmDealId: null };

  const stageId = await resolveDefaultStageId(db, source.config);

  const { data: deal } = await db
    .from("crm_deals")
    .insert({
      title: args.title,
      contact_id: contact.id,
      stage_id: stageId,
      status: "open",
      value_cents: args.valueCents,
      owner_pipedrive_id: args.owner,
      stage_changed_at: new Date().toISOString(),
    })
    .select("id")
    .single();
  if (deal) {
    await setDealSourceByName(db, deal.id, source.config.source_name ?? source.label).catch(() => {});
  }
  return { crmDealId: deal?.id ?? null };
}

/**
 * Why this engine must NOT reopen a closed deal (null = free to reopen):
 * a terminal lost reason (prefix match, case-insensitive), lost too recently,
 * or won when the engine says won deals stay won.
 */
export function reopenBlockedBy(
  cfg: IntakeSource["config"],
  deal: { status: string; lost_at?: string | null; lost_reason?: string | null }
): string | null {
  if (deal.status === "won") return cfg.never_reopen_won ? "won deal" : null;
  const reason = (deal.lost_reason ?? "").trim().toLowerCase();
  const terminal = (cfg.never_reopen_reasons ?? []).map((r) => r.trim().toLowerCase()).filter(Boolean);
  const hit = terminal.find((t) => reason.startsWith(t));
  if (hit) return `lost: ${deal.lost_reason!.split(" — ")[0]}`;
  const minDays = cfg.reopen_min_days_lost ?? 0;
  if (minDays > 0 && deal.lost_at) {
    const days = Math.floor((Date.now() - Date.parse(deal.lost_at)) / 86_400_000);
    if (days < minDays) return `lost ${days}d ago, under the ${minDays}d cooldown`;
  }
  return null;
}

function touchNote(source: IntakeSource, payload: IntakePayload): { subject: string; body: string } {
  const bits: string[] = [];
  if (payload.valueCents != null) bits.push(`$${Math.round(payload.valueCents / 100).toLocaleString()}`);
  if (payload.link) bits.push(payload.link);
  if (payload.note) bits.push(payload.note);
  return {
    subject: `🔁 ${source.label} — funnel touch`,
    body: bits.join("\n") || `${source.label} signal received`,
  };
}

/** Resolve an engine's default stage to a mirror uuid. crm_stage_id (native
 *  stages with no Pipedrive id, e.g. "Hot List Import") wins over the numeric
 *  pipedrive_stage_id. */
export async function resolveDefaultStageId(
  db: SupabaseClient,
  cfg: IntakeSource["config"]
): Promise<string | null> {
  if (cfg.crm_stage_id) {
    const { data } = await db.from("crm_stages").select("id").eq("id", cfg.crm_stage_id).maybeSingle();
    if (data) return data.id;
  }
  if (cfg.pipedrive_stage_id) {
    const { data } = await db
      .from("crm_stages")
      .select("id")
      .eq("pipedrive_stage_id", cfg.pipedrive_stage_id)
      .maybeSingle();
    return data?.id ?? null;
  }
  return null;
}

export async function processIntake(
  db: SupabaseClient,
  source: IntakeSource,
  payload: IntakePayload
): Promise<IntakeResult> {
  const email = normEmail(payload.email);
  const phone = normPhone(payload.phone);
  const externalId = payload.externalId ? String(payload.externalId).slice(0, 120) : null;

  // Claim first (12/8): with an external id, the audit row is inserted as
  // 'processing' BEFORE any work, so a concurrent twin (Gorgias fires three
  // webhooks in one second) hits the unique index and stops instead of creating
  // a second contact + deal. The final outcome then updates that same row.
  let claimId: string | null = null;
  const log = async (r: IntakeResult) => {
    const row = {
      source_id: source.id, external_id: externalId, email, phone, action: r.action, deal_id: r.dealId ?? null,
      detail: { ...(payload.meta ?? {}), note: r.detail, value_cents: payload.valueCents, link: payload.link },
    };
    try {
      if (claimId) await db.from("intake_events").update(row).eq("id", claimId);
      else await db.from("intake_events").insert(row);
    } catch {} // unique violation = concurrent duplicate; outcome already logged
    return r;
  };

  if (!email && !phone) return log({ action: "error", detail: "no email or phone in payload" });
  const writePd = source.config.write_pipedrive !== false;

  // Idempotency: this cart/submission/ticket was already processed (or is being processed right now).
  if (externalId) {
    const { data: claimed, error: claimErr } = await db
      .from("intake_events")
      .insert({ source_id: source.id, external_id: externalId, email, phone, action: "processing", detail: { ...(payload.meta ?? {}) } })
      .select("id")
      .maybeSingle();
    if (claimErr || !claimed) return { action: "skipped", detail: "duplicate external id" };
    claimId = claimed.id;
  }

  const contact = await findContact(db, email, phone);

  // DNC is absolute: no new deals, no reopens, no re-heat notes.
  if ((contact as any)?.dnc) return log({ action: "skipped", detail: "contact is DNC" });

  if (contact) {
    // Placeholder-name healing: recovery-era contacts were named by email
    // local-part. When any signal arrives carrying a real name, upgrade in
    // place (exact-placeholder match only — never overwrite a real name).
    const realName = payload.name?.trim();
    if (
      realName &&
      email &&
      (contact.name ?? "").toLowerCase() === email.split("@")[0].toLowerCase() &&
      realName.toLowerCase() !== (contact.name ?? "").toLowerCase()
    ) {
      await db.from("crm_contacts").update({ name: realName, updated_at: new Date().toISOString() }).eq("id", contact.id);
      contact.name = realName;
    }
    // Most recent deal for the contact decides the path.
    const { data: deals } = await db
      .from("crm_deals")
      .select("id, status, title, pipedrive_deal_id, owner_pipedrive_id, stage_id, lost_at, lost_reason")
      .eq("contact_id", contact.id)
      .order("updated_at", { ascending: false })
      .limit(5);
    const open = (deals ?? []).find((d) => d.status === "open");
    const closed = (deals ?? [])[0];
    const reopenBlock = closed && !open ? reopenBlockedBy(source.config, closed) : null;

    if (open) {
      // Fast-lane race repair: the Hot List Import safety net can create a
      // deal minutes before the OWNING engine's event arrives (same Klaviyo
      // signal, two ingestion cadences). When this engine's event lands on a
      // fresh recovery deal, claim it — retitle + re-source — so funnel
      // attribution stays correct. The normal funnel-touch note still runs.
      await maybeClaimRecoveryDeal(db, source, open, payload, email, contact.id, writePd);
      const behavior = source.config.on_existing_open ?? "note";
      // An unowned (pool) deal just showed real intent: give it to a rep now,
      // with the signal as the note, so someone actually follows up.
      if (behavior !== "skip" && open.owner_pipedrive_id == null && assignsPoolOnTouch(source)) {
        const owner = await nextIntakeOwner(db, source);
        if (owner != null) {
          const { data: rep } = await db.from("reps").select("name, email").eq("pipedrive_user_id", owner).maybeSingle();
          const stageId = source.config.reopen_to_default_stage ? await resolveDefaultStageId(db, source.config).catch(() => null) : null;
          await db.from("crm_deals").update({ owner_pipedrive_id: owner, ...(rep?.email ? { owner_email: rep.email } : {}), ...(stageId ? { stage_id: stageId, stage_changed_at: new Date().toISOString() } : {}), updated_at: new Date().toISOString() }).eq("id", open.id);
          const n = touchNote(source, payload);
          await db.from("crm_activities").insert([
            { deal_id: open.id, contact_id: contact.id, type: "system", subject: `🔀 Assigned to ${rep?.name ?? "a rep"} — ${source.label} signal on an unassigned deal`, body: "The deal was in the pool with no owner; this signal needs a follow-up, so it went to the next rep in rotation.", actor: "intake", occurred_at: new Date().toISOString() },
            { deal_id: open.id, contact_id: contact.id, type: "note", subject: n.subject, body: n.body, actor: "intake", occurred_at: eventTime(payload) },
          ]);
          return log({ action: "assigned", dealId: open.id, detail: `pool deal assigned to ${rep?.name ?? owner}` });
        }
      }
      if (behavior === "skip") return log({ action: "skipped", dealId: open.id, detail: "open deal exists" });
      if (behavior === "note" || behavior === undefined) {
        const n = touchNote(source, payload);
        await db.from("crm_activities").insert({
          deal_id: open.id,
          contact_id: contact.id,
          type: "note",
          subject: n.subject,
          body: n.body,
          actor: "intake",
          occurred_at: eventTime(payload), // bumps last_activity → re-heats (greatest() wins)
        });
        if (writePd && open.pipedrive_deal_id) {
          await enqueuePdSync(db, "note", { dealId: open.pipedrive_deal_id, content: `${n.subject}\n${n.body}` });
        }
        return log({ action: "noted", dealId: open.id });
      }
      // behavior === "new_deal" falls through to creation below.
    } else if (closed && reopenBlock && (source.config.on_existing_closed ?? "reopen_assign") !== "new_deal") {
      // Closed for a terminal reason / too recently / won: stays closed. One
      // quiet line per 30 days so the timeline shows they're still engaging
      // without the deal resurfacing on anyone's list.
      const n = touchNote(source, payload);
      const subject = `💤 Still closed — ${source.label} signal ignored (${reopenBlock})`;
      const { data: recent } = await db
        .from("crm_activities")
        .select("id")
        .eq("deal_id", closed.id)
        .eq("subject", subject)
        .gt("occurred_at", new Date(Date.now() - 30 * 86_400_000).toISOString())
        .limit(1)
        .maybeSingle();
      if (!recent) {
        await db.from("crm_activities").insert({
          deal_id: closed.id,
          contact_id: contact.id,
          type: "system",
          subject,
          body: n.body,
          actor: "intake",
          occurred_at: eventTime(payload),
        });
      }
      return log({ action: "skipped", dealId: closed.id, detail: `closed deal not reopened: ${reopenBlock}` });
    } else if (closed && (source.config.on_existing_closed ?? "reopen_assign") === "reopen_assign") {
      // Owner on reopen: recovery engines default to the deal's PREVIOUS owner
      // (they review whether it should really be reopened); otherwise keep the
      // original owner when still pool-eligible, else round-robin.
      let owner: number | null;
      // A previous owner only gets the deal back if they still work here (Parker, 12/15:
      // Hot List Import kept reopening his 1,500 lost deals to him months after he left).
      let prevActive = false;
      if (closed.owner_pipedrive_id) {
        const { data: prev } = await db.from("reps").select("active").eq("pipedrive_user_id", closed.owner_pipedrive_id).maybeSingle();
        prevActive = !!prev?.active;
      }
      if (source.config.reopen_keep_previous_owner && closed.owner_pipedrive_id && prevActive) {
        owner = closed.owner_pipedrive_id;
      } else {
        const eligible = prevActive && (source.config.owner_pool ?? []).some(
          (p) => p.enabled && p.pipedrive_id === closed.owner_pipedrive_id
        );
        owner = eligible ? closed.owner_pipedrive_id : await nextIntakeOwner(db, source);
      }
      // Optionally move the reopened deal into this engine's default stage so
      // every signal-driven deal sits in one reviewable place (records the
      // prior stage for context).
      let stageMove: { stage_id: string; stage_changed_at: string } | null = null;
      let priorStageName: string | null = null;
      if (source.config.reopen_to_default_stage) {
        const target = await resolveDefaultStageId(db, source.config);
        if (target && target !== closed.stage_id) {
          const { data: prior } = await db.from("crm_stages").select("name").eq("id", closed.stage_id).maybeSingle();
          priorStageName = prior?.name ?? null;
          stageMove = { stage_id: target, stage_changed_at: new Date().toISOString() };
        }
      }
      await db
        .from("crm_deals")
        .update({
          status: "open",
          lost_at: null,
          lost_reason: null,
          ...(owner ? { owner_pipedrive_id: owner } : {}),
          ...(stageMove ?? {}),
          updated_at: new Date().toISOString(),
        })
        .eq("id", closed.id);
      const n = touchNote(source, payload);
      const reopenBody = priorStageName ? `Was in "${priorStageName}".\n${n.body}` : n.body;
      await db.from("crm_activities").insert({
        deal_id: closed.id,
        contact_id: contact.id,
        type: "system",
        subject: `♻️ Reopened via ${source.label} — review`,
        body: reopenBody,
        actor: "intake",
        occurred_at: eventTime(payload),
      });
      if (writePd && closed.pipedrive_deal_id) {
        const fields = { status: "open", ...(owner ? { owner_id: owner } : {}) };
        try {
          await updateDealStage(closed.pipedrive_deal_id, fields as any);
        } catch {
          await enqueuePdSync(db, "deal_update", { dealId: closed.pipedrive_deal_id, fields });
        }
        await enqueuePdSync(db, "note", { dealId: closed.pipedrive_deal_id, content: `♻️ Reopened via ${source.label}\n${n.body}` });
      }
      return log({ action: "reopened", dealId: closed.id });
    }
  }

  // No contact / no relevant deal (or explicit new_deal behavior) → create.
  // Email-keyed when we have one; phone-keyed otherwise (surveys went
  // email-optional with the 8/8 opt-in — most submissions are phone-only).
  const owner = await nextIntakeOwner(db, source);
  const name = payload.name?.trim() || (email ? email.split("@")[0] : phone!);
  // Template vars: {label} {name} {email} {external_id}
  let title = (source.config.title_template ?? `${source.label} - {name}`)
    .replace("{label}", source.label)
    .replace("{external_id}", externalId ?? "")
    .replace("{email}", email ?? "")
    .replace("{name}", name)
    .replace(/\s+/g, " ")
    .trim();
  // Parallel-run marker: makes engine-created deals visibly distinct from
  // the Zap's while both run; clear it in Settings once the Zap retires.
  if (source.config.title_marker) title = `${title} ${source.config.title_marker}`.trim();
  let crmDealId: string | null = null;
  let detail: string | undefined;
  if (writePd) {
    // Dual-write creator (PD + immediate mirror, race-free). If Pipedrive is
    // down or rate-limited, fall back to native — the lead never depends on PD.
    try {
      const result = email
        ? await createDealFromEmail(db, {
            email,
            name,
            title,
            ownerPipedriveId: owner,
            pipedriveStageId: source.config.pipedrive_stage_id ?? null,
            valueCents: payload.valueCents ?? null,
            enrichPhone: phone ? false : source.config.enrich_phone !== false,
            providedPhone: phone,
            skipIfOpenDeal: true, // safety vs races / parallel Zapier during migration
            sourceName: source.config.source_name ?? source.label,
          })
        : await createDealFromPhone(db, {
            phone: phone!,
            name,
            title,
            ownerPipedriveId: owner,
            pipedriveStageId: source.config.pipedrive_stage_id ?? null,
            sourceName: source.config.source_name ?? source.label,
          });
      if (!result.created) return log({ action: "skipped", dealId: result.crmDealId ?? null, detail: result.skippedReason });
      crmDealId = result.crmDealId ?? null;
    } catch (e) {
      const native = await createDealNative(db, source, { email, phone, name, title, owner, valueCents: payload.valueCents ?? null });
      crmDealId = native.crmDealId;
      detail = `pd unavailable, created native-only: ${e instanceof Error ? e.message : "pd error"}`;
    }
  } else {
    const native = await createDealNative(db, source, { email, phone, name, title, owner, valueCents: payload.valueCents ?? null });
    crmDealId = native.crmDealId;
  }
  if (!crmDealId) return log({ action: "error", detail: detail ?? "create failed" });

  // First touch note (cart link / value / intake notes) so the rep has context.
  if (payload.link || payload.valueCents != null || payload.note) {
    const n = touchNote(source, payload);
    await db.from("crm_activities").insert({
      deal_id: crmDealId,
      type: "note",
      subject: `🛒 ${source.label}`,
      body: n.body,
      actor: "intake",
      occurred_at: eventTime(payload),
    });
  }
  // Every intake path: if our site beacon already knows this email, fold the
  // visitor's ad-click history onto the (possibly brand-new) contact so the
  // deal page chip and campaign attribution see the click.
  if (email) {
    try {
      const { mergeFromVisitorLink } = await import("./attribution");
      await mergeFromVisitorLink(db, email);
    } catch {}
  }
  return log({ action: "created", dealId: crmDealId, detail });
}
