import { NextRequest, NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase";
import { getSessionUser } from "@/lib/auth";
import { envOptional } from "@/lib/env";
import { updateDealStage, addDealNote, createActivity, updateActivity } from "@/lib/pipedrive";
import { enqueuePdSync } from "@/lib/pd-sync";
import { extractMentions, withMentions } from "@/lib/mentions";
import { resolveReprospect } from "@/lib/reprospect";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Deal detail: full record + timeline (native activities ∪ captured calls). */
export async function GET(req: NextRequest) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const params = new URL(req.url).searchParams;
  const id = params.get("id");
  const pdId = params.get("pdId"); // dialer leads know the Pipedrive id
  if (!id && !pdId) return NextResponse.json({ error: "id or pdId required" }, { status: 400 });

  const db = supabaseAdmin();
  let q = db
    .from("crm_deals")
    .select(
      "*, crm_stages ( id, name, pipeline_id, crm_pipelines ( id, name ) ), crm_contacts ( id, name, emails, phones, org_name, attribution, sms_consent, sms_consent_at, sms_consent_source )"
    );
  q = id ? q.eq("id", id) : q.eq("pipedrive_deal_id", Number(pdId));
  const { data: deal, error } = await q.maybeSingle();
  if (error || !deal) return NextResponse.json({ error: "not found" }, { status: 404 });

  // Existing camper owner? (Demo Finder directory.) Reps shouldn't cold-prospect
  // someone who already bought — but a deal can carry an existing owner outside
  // the reprospect pool (e.g. Parker's won deals that were never moved to the
  // Confirmation Pipeline, since reassigned to other reps). Surface a badge in
  // the deal view / dialer so the rep catches it. Match by crm contact id or
  // any email on file (camper_owners emails are stored lowercased).
  let existingOwner:
    | { name: string | null; orderName: string | null; orderAt: string | null; version: string | null }
    | null = null;
  try {
    const ownerEmails = ((deal.crm_contacts?.emails as any[]) ?? [])
      .map((e) => (e.value ?? "").trim().toLowerCase())
      .filter(Boolean);
    const ors: string[] = [];
    if (deal.contact_id) ors.push(`contact_id.eq.${deal.contact_id}`);
    for (const e of ownerEmails) ors.push(`email.eq.${e}`);
    if (ors.length) {
      const { data: co } = await db
        .from("camper_owners")
        .select("name, camper_order_name, camper_order_at, version")
        .or(ors.join(","))
        .order("camper_order_at", { ascending: false, nullsFirst: false })
        .limit(1)
        .maybeSingle();
      if (co) {
        existingOwner = {
          name: co.name ?? null,
          orderName: co.camper_order_name ?? null,
          orderAt: co.camper_order_at ?? null,
          version: co.version ?? null,
        };
      }
    }
  } catch {}

  // Quo logs calls/notes on the person, not the deal — pull the contact's
  // activities into the deal timeline too, or most history is invisible.
  const activityFilter = deal.contact_id
    ? `deal_id.eq.${deal.id},contact_id.eq.${deal.contact_id}`
    : `deal_id.eq.${deal.id}`;
  // Inbound texts live in sms_messages (webhook-fed), keyed by phone — merge
  // them into the timeline so replies show on the deal page. Outbound texts
  // already land as crm_activities rows at send time.
  const timelinePhones = ((deal.crm_contacts?.phones as any[]) ?? [])
    .map((p) => p.e164 ?? p.value)
    .filter(Boolean);
  const [activities, calls, stages, sprints, dealSprints, owners, inboundSms] = await Promise.all([
    db
      .from("crm_activities")
      .select("id, type, subject, body, actor, due_at, done_at, occurred_at, deal_id, meta")
      .or(activityFilter)
      .order("occurred_at", { ascending: false })
      .limit(150),
    db
      .from("call_events")
      .select("quo_call_id, direction, started_at, duration_s, classification, disposition, transcript:raw->>transcript, quality:raw->client_quality, vm_mp3:raw->>vm_mp3")
      .or(
        deal.pipedrive_deal_id
          ? `crm_deal_id.eq.${deal.id},deal_id.eq.${deal.pipedrive_deal_id}`
          : `crm_deal_id.eq.${deal.id}`
      )
      .order("started_at", { ascending: false })
      .limit(25),
    db
      .from("crm_stages")
      .select("id, name, pipeline_id, crm_pipelines ( name )")
      .order("sort_order"),
    db
      .from("crm_sprints")
      .select("id, name, owner")
      .eq("status", "active")
      .order("created_at", { ascending: false }),
    db.from("crm_sprint_items").select("sprint_id").eq("deal_id", deal.id),
    db.from("app_users").select("email, role").order("email"),
    timelinePhones.length
      ? db
          .from("sms_messages")
          .select("id, body, media, sent_at, our_number")
          .eq("direction", "incoming")
          .in("peer_phone", timelinePhones)
          .order("sent_at", { ascending: false })
          .limit(30)
      : Promise.resolve({ data: [] as any[] }),
  ]);
  const [{ data: sources }, { data: pipelines }, { data: reviewRows }] = await Promise.all([
    db.from("deal_sources").select("id, name").order("sort_order").order("name"),
    db.from("crm_pipelines").select("id, name").order("sort_order").order("name"),
    db.from("call_reviews").select("activity_id, quo_call_id").eq("deal_id", deal.id),
  ]);
  const reviewedActs = new Set((reviewRows ?? []).map((r) => r.activity_id).filter(Boolean));
  const reviewedCalls = new Set((reviewRows ?? []).map((r) => r.quo_call_id).filter(Boolean));

  // Open/click stats for tracked outbound emails, keyed by activity id.
  const emailActIds = (activities.data ?? []).filter((a) => a.type === "email").map((a) => a.id);
  const trackByActivity = new Map<string, { opens: number; clicks: number; lastOpenAt: string | null }>();
  if (emailActIds.length) {
    const { data: tracks } = await db
      .from("email_tracking")
      .select("activity_id, opens, clicks, last_open_at")
      .in("activity_id", emailActIds);
    for (const t of tracks ?? []) {
      if (t.activity_id) trackByActivity.set(t.activity_id, { opens: t.opens, clicks: t.clicks, lastOpenAt: t.last_open_at });
    }
  }

  const timeline = [
    ...(activities.data ?? []).map((a) => ({
      id: a.id,
      kind: a.type,
      at: a.occurred_at,
      title: (a.subject ?? a.type) + (a.deal_id === deal.id ? "" : " · (contact)"),
      body: a.body,
      media: (a as any).meta?.media ?? null,
      actor: a.actor,
      done: Boolean(a.done_at),
      due: a.due_at,
      priority: Boolean((a as any).meta?.priority),
      // Missed-call callback tasks carry the number to dial back.
      callbackPhone: (a as any).meta?.callback_phone ?? null,
      // Same "real call material" bar as the AI profiler (Quo summaries live
      // in call bodies until the port; short dial stubs aren't reviewable).
      reviewable: a.type === "call" && (a.body ?? "").trim().length > 120,
      // Inbound Gmail rows are replyable; outbound tracked rows carry stats.
      emailDirection: a.type === "email" ? ((a as any).meta?.direction ?? null) : null,
      track: a.type === "email" ? trackByActivity.get(a.id) ?? null : null,
      reviewed: reviewedActs.has(a.id),
    })),
    ...((calls as any).data ?? []).map((c: any) => ({
      kind: "call",
      at: c.started_at,
      title:
        c.classification === "voicemail"
          ? "📼 Voicemail"
          : c.direction === "incoming" && c.classification === "no_answer"
            ? "📵 Missed call"
            : `${c.direction === "incoming" ? "Inbound" : "Outbound"} call · ${c.classification ?? "—"}${c.disposition ? ` · ${c.disposition}` : ""}`,
      body: [
        c.duration_s ? `${Math.round(c.duration_s / 60)}m ${c.duration_s % 60}s` : null,
        c.quality
          ? `📶 ${c.quality.avg_loss_pct ?? 0}% loss · ${c.quality.max_jitter_ms ?? 0}ms jitter`
          : null,
        c.transcript ? `🎙 ${c.transcript}` : null,
      ]
        .filter(Boolean)
        .join(" — "),
      audio: c.vm_mp3 ?? null,
      actor: null,
      done: true,
      due: null,
      callId: c.quo_call_id,
      reviewable: Boolean(c.transcript && String(c.transcript).trim().length > 120),
      reviewed: reviewedCalls.has(c.quo_call_id),
    })),
    ...((inboundSms as any).data ?? []).map((m: any) => ({
      id: `sms-in-${m.id}`,
      kind: "sms",
      at: m.sent_at,
      title: "💬 Text received",
      body: m.body,
      media: m.media ?? null,
      actor: null,
      done: true,
      due: null,
    })),
  ].sort((a, b) => (b.at ?? "").localeCompare(a.at ?? ""));

  // Call counters: every call tied to this deal or any of the contact's
  // numbers — dials, talk, answer rate.
  const contactPhones = ((deal.crm_contacts?.phones as any[]) ?? [])
    .map((p) => p.e164 ?? p.value)
    .filter(Boolean);
  let callStats: { dials: number; answered: number; talkS: number; inbound: number } | null = null;
  if (contactPhones.length > 0 || deal.pipedrive_deal_id) {
    const { data: cs } = await db.rpc("deal_call_stats", {
      p_phones: contactPhones,
      p_deal_id: deal.pipedrive_deal_id ?? null,
    });
    const row = Array.isArray(cs) ? cs[0] : cs;
    if (row) {
      callStats = {
        dials: Number(row.dials),
        answered: Number(row.answered),
        talkS: Number(row.talk_s),
        inbound: Number(row.inbound),
      };
    }
  }

  // Ad attribution chip: contact's source/campaign + estimated channel CPL.
  let adInfo: { source: string | null; campaign: string | null; channel: string | null; leadCostCents: number | null } | null = null;
  let adJourney: unknown = null;
  try {
    const { contactAdInfo, cachedLeadCost, computeAdJourney, campaignStats } = await import("@/lib/lead-cost");
    const info = contactAdInfo(deal.crm_contacts?.attribution);
    if (info.source || info.channel) {
      const report = await cachedLeadCost(db, 30);
      const cpl = info.channel ? report.channels.find((c) => c.channel === info.channel)?.cplCents ?? null : null;
      // Resolve raw campaign ids to names where the platform API knows them.
      if (info.channel && info.campaign) {
        const camp = (await campaignStats(db, 400)).get(`${info.channel}|${info.campaign}`);
        if (camp?.name) info.campaign = camp.name;
      }
      adInfo = { ...info, leadCostCents: cpl };
    }
    const contactEmails = ((deal.crm_contacts?.emails as any[]) ?? []).map((e) => e.value).filter(Boolean);
    // Just-in-time identity: a lead who applied off-site (Synchrony) joins the
    // Klaviyo list before the beacon's attr_vid reaches their profile, so the
    // intake couldn't link their browser and the first view of the deal showed
    // no ad click even though the click was recorded (Kyle 12/18). If nothing
    // is linked yet, ask Klaviyo once before building the journey.
    if (contactEmails.length) {
      const lower = contactEmails.map((e: string) => e.toLowerCase());
      const { data: links } = await db.from("web_visitor_links").select("visitor_id").in("email", lower).limit(1);
      if (!links?.length) {
        try {
          const { getProfileByEmail } = await import("@/lib/klaviyo");
          const { touchesFromFlat, mergeContactAttribution, linkVisitor } = await import("@/lib/attribution");
          const profile = await getProfileByEmail(lower[0]);
          if (profile?.properties) {
            await mergeContactAttribution(db, lower[0], touchesFromFlat(profile.properties));
            await linkVisitor(db, profile.properties, lower[0]);
          }
        } catch {}
      }
    }
    adJourney = await computeAdJourney(db, contactEmails, deal.crm_contacts?.attribution);
  } catch {}

  // Website activity (attr.js v2 behavior events for linked visitors).
  let webActivity: unknown = null;
  try {
    const { computeWebActivity } = await import("@/lib/web-activity");
    const contactEmails = ((deal.crm_contacts?.emails as any[]) ?? []).map((e) => e.value).filter(Boolean);
    webActivity = await computeWebActivity(db, contactEmails);
  } catch {}

  // Build Survey run that produced this lead (web-form field survey_run_id).
  const { data: surveyIe } = await db.from("intake_events").select("detail").eq("deal_id", deal.id).not("detail->fields->>survey_run_id", "is", null).order("created_at", { ascending: false }).limit(1).maybeSingle();
  const surveyRunId = ((surveyIe as any)?.detail?.fields?.survey_run_id as string | undefined) ?? null;

  // Ops quotes linked to this deal (docs/ops-integration.md).
  const { data: opsQuotes } = await db.from("ops_quotes").select("*").eq("crm_deal_id", deal.id).order("updated_at", { ascending: false });

  // AI buyer profile (if one has been built for this deal).
  const { data: aiProfile } = await db.from("deal_profiles").select("*").eq("deal_id", deal.id).maybeSingle();

  // Should the client auto-build/refresh on open? Enabled + eligible + new
  // activity since the last run. Loose by design — the engine re-checks
  // debounce/budget/require-transcript and no-ops (free) if nothing's due.
  let aiProfileStale = false;
  try {
    const { loadAiConfig } = await import("@/lib/ai-profiler");
    const cfg = await loadAiConfig(db);
    if (cfg.enabled && deal.status === "open") {
      const pipeName = (deal.crm_stages as any)?.crm_pipelines?.name ?? "";
      const scopeOk = cfg.pipelines.length === 0 || cfg.pipelines.includes(pipeName);
      const valueOk = cfg.min_value_cents == null || (deal.value_cents ?? 0) >= cfg.min_value_cents;
      const activeOk =
        cfg.active_days <= 0 ||
        (deal.last_activity_at != null &&
          deal.last_activity_at >= new Date(Date.now() - cfg.active_days * 86_400_000).toISOString());
      const processedAt = (aiProfile?.watermark as any)?.processed_at ?? null;
      // "New" = content the model actually reads (transcripts + note/email
      // bodies on THIS deal) — mirrors the engine's input hash so call stubs
      // and scheduled follow-ups don't flag the profile stale.
      const latestContentAt = ((activities.data ?? []) as any[]).reduce<string | null>((best, a) => {
        if (a.deal_id !== deal.id || !a.occurred_at) return best;
        const bodyLen = (a.body ?? "").trim().length;
        const contentful = (a.type === "call" && bodyLen > 120) || ((a.type === "note" || a.type === "email") && bodyLen > 0);
        return contentful && (!best || a.occurred_at > best) ? a.occurred_at : best;
      }, null);
      const hasNew = !aiProfile || (latestContentAt != null && (!processedAt || latestContentAt > processedAt));
      aiProfileStale = scopeOk && valueOk && activeOk && hasNew;
    }
  } catch {}

  // Active drip campaign on this deal (Outbox-driven follow-ups).
  const { data: enr } = await db
    .from("campaign_enrollments")
    .select("id, status, current_step, next_step_at, hold_reason, enrolled_at, campaigns ( id, name, mode )")
    .eq("deal_id", deal.id)
    .eq("status", "active")
    .limit(1)
    .maybeSingle();
  const campaignEnrollment = enr
    ? { id: enr.id, campaignId: (enr as any).campaigns?.id, name: (enr as any).campaigns?.name ?? "Campaign", mode: (enr as any).campaigns?.mode ?? "macro", currentStep: enr.current_step, nextStepAt: enr.next_step_at, holdReason: enr.hold_reason, enrolledAt: enr.enrolled_at }
    : null;

  return NextResponse.json({
    deal,
    timeline,
    callStats,
    adInfo,
    adJourney,
    webActivity,
    opsQuotes: opsQuotes ?? [],
    surveyRunId,
    aiProfile: aiProfile ?? null,
    aiProfileStale,
    sources: sources ?? [],
    pipelines: pipelines ?? [],
    stages: stages.data ?? [],
    sprints: sprints.data ?? [],
    dealSprintIds: (dealSprints.data ?? []).map((s) => s.sprint_id),
    sprintOwners: (owners.data ?? []).map((u) => u.email),
    existingOwner,
    campaignEnrollment,
  });
}

/**
 * Edit a deal (stage move / status / add note). Write-through: the local
 * mirror updates immediately, and the same change is pushed to Pipedrive so
 * nothing diverges before cutover. If Pipedrive is unavailable (budget), the
 * local edit stands and the write-through error is reported.
 */
export async function POST(req: NextRequest) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  let body: {
    id?: string;
    lostCategory?: { key?: string; competitor?: string; detail?: string };
    title?: string;
    valueDollars?: number | null;
    stageId?: string;
    status?: string;
    soldAt?: string | null; // sale date for won deals (Confirm modal / later edit); Shopify detection wins when the rep didn't pick one
    lostReason?: string;
    note?: string;
    noteTitle?: string;
    sprintSnoozeUntil?: string | null;
    ownerPipedriveId?: number | null;
    activity?: { type: string; subject: string; dueAt?: string | null; priority?: boolean };
    logActivity?: { type: string; subject: string; body?: string; occurredAt?: string };
    sourceId?: string | null;
    truckModel?: string | null;
    interests?: string[];
    completeActivityId?: string;
    editActivity?: { activityId: string; subject?: string; type?: string; dueAt?: string | null; body?: string | null; priority?: boolean };
    deleteActivityId?: string;
    sprint?: { sprintId?: string; name?: string; owner?: string };
  };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid json" }, { status: 400 });
  }
  if (!body.id) return NextResponse.json({ error: "id required" }, { status: 400 });

  const db = supabaseAdmin();
  const { data: deal } = await db
    .from("crm_deals")
    .select("id, pipedrive_deal_id, contact_id, title")
    .eq("id", body.id)
    .maybeSingle();
  if (!deal) return NextResponse.json({ error: "not found" }, { status: 404 });

  let writeThroughError: string | null = null;
  const canWriteThrough = Boolean(envOptional("PIPEDRIVE_API_TOKEN")) && deal.pipedrive_deal_id;

  // Log something that already happened (manual timeline entry). Lands as a
  // completed activity — bumps last_activity_at and shows on the timeline.
  if (body.logActivity) {
    const { type, subject, body: note, occurredAt } = body.logActivity;
    if (!["call", "meeting", "email", "sms", "task", "note"].includes(type) || !subject?.trim()) {
      return NextResponse.json({ error: "activity type/subject invalid" }, { status: 400 });
    }
    const at = occurredAt || new Date().toISOString();
    const { data: inserted, error } = await db
      .from("crm_activities")
      .insert({
        deal_id: deal.id,
        contact_id: deal.contact_id,
        type,
        subject: subject.trim(),
        body: note?.trim() || null,
        actor: user.email,
        occurred_at: at,
        done_at: at, // it already happened
        meta: withMentions(null, await extractMentions(db, note)),
      })
      .select("id")
      .single();
    if (error || !inserted) return NextResponse.json({ error: "db error" }, { status: 500 });
    // Pipedrive gets a completed activity (skip 'note' — no matching PD type).
    if (canWriteThrough && type !== "note") {
      await enqueuePdSync(db, "activity_create", {
        dealId: deal.pipedrive_deal_id,
        subject: subject.trim(),
        type: type === "sms" ? "task" : type,
        dueAtIso: at,
        done: true,
        crmActivityId: inserted.id,
      });
    }
  }

  // Schedule an activity (call / task / meeting / email) with a due time.
  // CRM row first; Pipedrive immediately if possible, else via the outbox.
  if (body.activity) {
    const { type, subject, dueAt, priority } = body.activity;
    if (!["call", "task", "meeting", "email"].includes(type) || !subject?.trim()) {
      return NextResponse.json({ error: "activity type/subject invalid" }, { status: 400 });
    }
    // Every caller of this path is scheduling something; a missing due date
    // would silently save a "done" activity that never reaches the calendar
    // (Colton 10/28). Completed activities go through the log path instead.
    if (!dueAt || Number.isNaN(Date.parse(dueAt))) {
      return NextResponse.json({ error: "Pick a date for the activity" }, { status: 400 });
    }
    const { data: inserted, error } = await db
      .from("crm_activities")
      .insert({
        deal_id: deal.id,
        contact_id: deal.contact_id,
        type,
        subject: subject.trim(),
        actor: user.email,
        due_at: dueAt ?? null,
        occurred_at: new Date().toISOString(),
        // ⭐ Priority → countdown banner + due-time popup (PriorityFollowupWatcher).
        ...(priority && dueAt ? { meta: { priority: true } } : {}),
      })
      .select("id")
      .single();
    if (error || !inserted) return NextResponse.json({ error: "db error" }, { status: 500 });
    if (canWriteThrough) {
      try {
        const pdId = await createActivity({
          dealId: deal.pipedrive_deal_id!,
          subject: subject.trim(),
          type,
          dueAtIso: dueAt ?? null,
        });
        if (pdId) {
          await db.from("crm_activities").update({ pipedrive_activity_id: pdId }).eq("id", inserted.id);
        }
      } catch {
        await enqueuePdSync(db, "activity_create", {
          dealId: deal.pipedrive_deal_id,
          subject: subject.trim(),
          type,
          dueAtIso: dueAt ?? null,
          crmActivityId: inserted.id,
        });
        writeThroughError = "Pipedrive busy — queued, will sync automatically";
      }
    }
    // Scheduling a future activity on a reprospecting-pool deal reclaims it.
    if (dueAt) {
      await resolveReprospect(db, {
        crmDealId: deal.id,
        repEmail: user.email,
        repPipedriveId: user.pipedriveUserId,
        event: "scheduled",
      });
    }
  }

  // Mark a scheduled activity done (write-through to Pipedrive when linked).
  if (body.completeActivityId) {
    const { data: act } = await db
      .from("crm_activities")
      .select("id, pipedrive_activity_id")
      .eq("id", body.completeActivityId)
      .maybeSingle();
    if (!act) return NextResponse.json({ error: "activity not found" }, { status: 404 });
    const { error } = await db
      .from("crm_activities")
      .update({ done_at: new Date().toISOString() })
      .eq("id", act.id);
    if (error) return NextResponse.json({ error: "db error" }, { status: 500 });
    if (act.pipedrive_activity_id && canWriteThrough) {
      try {
        await updateActivity(act.pipedrive_activity_id, { done: 1 });
      } catch {
        await enqueuePdSync(db, "activity_done", { pipedriveActivityId: act.pipedrive_activity_id });
        writeThroughError = "Pipedrive busy — queued, will sync automatically";
      }
    }
  }

  // Rename the deal. CRM-first; title written through to Pipedrive.
  if (body.title !== undefined) {
    const title = body.title.trim();
    if (!title) return NextResponse.json({ error: "title required" }, { status: 400 });
    await db.from("crm_deals").update({ title, updated_at: new Date().toISOString() }).eq("id", deal.id);
    if (canWriteThrough) {
      try {
        await updateDealStage(deal.pipedrive_deal_id!, { title });
      } catch {
        await enqueuePdSync(db, "deal_update", { dealId: deal.pipedrive_deal_id, fields: { title } });
        writeThroughError = "Pipedrive busy — queued, will sync automatically";
      }
    }
  }

  // Deal value. CRM-first; written through to Pipedrive.
  if (body.valueDollars !== undefined) {
    const cents = body.valueDollars == null ? null : Math.round(body.valueDollars * 100);
    if (cents != null && (!Number.isFinite(cents) || cents < 0)) {
      return NextResponse.json({ error: "invalid value" }, { status: 400 });
    }
    await db.from("crm_deals").update({ value_cents: cents, updated_at: new Date().toISOString() }).eq("id", deal.id);
    if (canWriteThrough) {
      try {
        await updateDealStage(deal.pipedrive_deal_id!, { value: body.valueDollars ?? 0 });
      } catch {
        await enqueuePdSync(db, "deal_update", { dealId: deal.pipedrive_deal_id, fields: { value: body.valueDollars ?? 0 } });
        writeThroughError = "Pipedrive busy — queued, will sync automatically";
      }
    }
  }

  // Primary interests — CRM-native (no Pipedrive field). Removals are
  // CORRECTIONS: pinned so the AI profiler never re-adds them; re-adding a
  // chip manually lifts the pin.
  if (body.interests !== undefined) {
    const clean = [...new Set((body.interests ?? []).map((s) => s.trim()).filter(Boolean))];
    const { data: cur } = await db.from("crm_deals").select("interests").eq("id", deal.id).maybeSingle();
    const before = new Set(((cur?.interests as string[]) ?? []));
    const after = new Set(clean);
    const removed = [...before].filter((i) => !after.has(i));
    const added = clean.filter((i) => !before.has(i));
    const { error } = await db.from("crm_deals").update({ interests: clean }).eq("id", deal.id);
    if (error) return NextResponse.json({ error: "db error" }, { status: 500 });
    if (removed.length || added.length) {
      const { data: prof } = await db.from("deal_profiles").select("corrections").eq("deal_id", deal.id).maybeSingle();
      if (prof || removed.length) {
        const corr = { ...((prof?.corrections as any) ?? {}) };
        const cur2: string[] = Array.isArray(corr.interests_removed) ? corr.interests_removed : [];
        corr.interests_removed = [...new Set([...cur2.filter((i: string) => !added.includes(i)), ...removed])];
        await db
          .from("deal_profiles")
          .upsert({ deal_id: deal.id, corrections: corr, updated_at: new Date().toISOString() }, { onConflict: "deal_id" });
      }
    }
  }

  // Truck model — manual entry from conversation. CRM-native.
  if (body.truckModel !== undefined) {
    const { error } = await db
      .from("crm_deals")
      .update({ truck_model: body.truckModel?.trim() || null })
      .eq("id", deal.id);
    if (error) return NextResponse.json({ error: "db error" }, { status: 500 });
  }

  // Source assignment — CRM-native, no Pipedrive write-through (we own it).
  if (body.sourceId !== undefined) {
    const { error } = await db
      .from("crm_deals")
      .update({ source_id: body.sourceId || null })
      .eq("id", deal.id);
    if (error) return NextResponse.json({ error: "db error" }, { status: 500 });
  }

  // Reschedule / retitle / retype a scheduled activity.
  if (body.editActivity?.activityId) {
    const e = body.editActivity;
    const { data: act } = await db
      .from("crm_activities")
      .select("id, pipedrive_activity_id, meta")
      .eq("id", e.activityId)
      .maybeSingle();
    if (!act) return NextResponse.json({ error: "activity not found" }, { status: 404 });
    const patch: Record<string, unknown> = {};
    if (e.priority !== undefined) {
      // Merge, never clobber — meta also carries mentions/media.
      const meta = { ...((act.meta as Record<string, unknown>) ?? {}) };
      if (e.priority) meta.priority = true;
      else delete meta.priority;
      patch.meta = meta;
    }
    if (e.subject?.trim()) patch.subject = e.subject.trim();
    if (e.type && ["call", "sms", "email", "task", "note", "meeting"].includes(e.type)) patch.type = e.type;
    if (e.dueAt !== undefined) patch.due_at = e.dueAt;
    if (e.body !== undefined) {
      patch.body = e.body?.trim() || null;
      // Re-extract mentions so edits can add (or remove) tags.
      const mentions = await extractMentions(db, e.body);
      patch.meta = { ...((act.meta as Record<string, unknown>) ?? {}), mentions };
    }
    if (Object.keys(patch).length === 0) return NextResponse.json({ error: "nothing to change" }, { status: 400 });
    const { error } = await db.from("crm_activities").update(patch).eq("id", act.id);
    if (error) return NextResponse.json({ error: "db error" }, { status: 500 });
    if (act.pipedrive_activity_id) {
      const fields: Record<string, unknown> = {};
      if (patch.subject) fields.subject = patch.subject;
      if (patch.type) fields.type = patch.type;
      if (e.dueAt) {
        const d = new Date(e.dueAt);
        fields.due_date = d.toISOString().slice(0, 10);
        fields.due_time = d.toISOString().slice(11, 16);
      }
      await enqueuePdSync(db, "activity_edit", {
        pipedriveActivityId: act.pipedrive_activity_id,
        fields,
      });
    }
  }

  // Remove a scheduled activity outright.
  if (body.deleteActivityId) {
    const { data: act } = await db
      .from("crm_activities")
      .select("id, pipedrive_activity_id")
      .eq("id", body.deleteActivityId)
      .maybeSingle();
    if (!act) return NextResponse.json({ error: "activity not found" }, { status: 404 });
    const { error } = await db.from("crm_activities").delete().eq("id", act.id);
    if (error) return NextResponse.json({ error: "db error" }, { status: 500 });
    if (act.pipedrive_activity_id) {
      await enqueuePdSync(db, "activity_delete", { pipedriveActivityId: act.pipedrive_activity_id });
    }
  }

  // Add this deal to a call sprint — existing, or created on the spot.
  if (body.sprint) {
    let sprintId = body.sprint.sprintId ?? null;
    if (!sprintId && body.sprint.name?.trim() && body.sprint.owner?.trim()) {
      const { data: created, error } = await db
        .from("crm_sprints")
        .insert({ name: body.sprint.name.trim(), owner: body.sprint.owner.trim() })
        .select("id")
        .single();
      if (error || !created) return NextResponse.json({ error: "db error" }, { status: 500 });
      sprintId = created.id;
    }
    if (!sprintId) return NextResponse.json({ error: "sprintId or name+owner required" }, { status: 400 });
    const { count } = await db
      .from("crm_sprint_items")
      .select("*", { count: "exact", head: true })
      .eq("sprint_id", sprintId);
    const { error } = await db
      .from("crm_sprint_items")
      .upsert(
        { sprint_id: sprintId, deal_id: deal.id, position: count ?? 0 },
        { onConflict: "sprint_id,deal_id", ignoreDuplicates: true }
      );
    if (error) return NextResponse.json({ error: "db error" }, { status: 500 });
  }

  // Manual sprint-list snooze (Actions card): date = excluded until then;
  // null clears. System note keeps the timeline honest about why the deal
  // went quiet.
  if (body.sprintSnoozeUntil !== undefined) {
    const until = body.sprintSnoozeUntil;
    if (until !== null && !/^\d{4}-\d{2}-\d{2}$/.test(until)) {
      return NextResponse.json({ error: "sprintSnoozeUntil must be YYYY-MM-DD or null" }, { status: 400 });
    }
    const { error } = await db
      .from("crm_deals")
      .update({ sprint_snooze_until: until, updated_at: new Date().toISOString() })
      .eq("id", deal.id);
    if (error) return NextResponse.json({ error: "db error" }, { status: 500 });
    await db.from("crm_activities").insert({
      deal_id: deal.id,
      type: "system",
      subject: until ? `😴 Snoozed from call lists until ${until}` : "⏰ Call-list snooze cleared",
      actor: user.email,
      meta: {},
    });
  }

  if (body.note?.trim()) {
    const title = body.noteTitle?.trim();
    const { error } = await db.from("crm_activities").insert({
      deal_id: deal.id,
      type: "note",
      subject: title ? `📝 ${title}` : null,
      body: body.note.trim(),
      actor: user.email,
      meta: withMentions(null, await extractMentions(db, body.note)),
    });
    if (error) return NextResponse.json({ error: "db error" }, { status: 500 });
    if (canWriteThrough) {
      try {
        await addDealNote(deal.pipedrive_deal_id!, body.note.trim());
      } catch {
        await enqueuePdSync(db, "note", { dealId: deal.pipedrive_deal_id, content: body.note.trim() });
        writeThroughError = "Pipedrive busy — queued, will sync automatically";
      }
    }
  }

  if (body.ownerPipedriveId !== undefined) {
    // null = unassign (back to the pool). Pipedrive can't hold an ownerless
    // deal, so Cainen's PD account (24723797) fronts the pool there — the
    // mirror translates him back to null on sync.
    const newOwner = body.ownerPipedriveId ?? null;
    // Assigning a real owner resets the lost-to-pool GATE (clears pool_released_at
    // so cooldown/fresh-signal don't keep gating a re-engaged deal), but keeps
    // pool_released_reason as permanent lost history — status reverts to 'open'
    // on release, so that column is the only structured record it was lost.
    const ownerPatch: Record<string, unknown> = { owner_pipedrive_id: newOwner, updated_at: new Date().toISOString() };
    if (newOwner != null) ownerPatch.pool_released_at = null;
    const { error } = await db.from("crm_deals").update(ownerPatch).eq("id", deal.id);
    if (error) return NextResponse.json({ error: "db error" }, { status: 500 });
    const pdOwner = newOwner ?? 24723797;
    if (canWriteThrough) {
      try {
        await updateDealStage(deal.pipedrive_deal_id!, { owner_id: pdOwner });
      } catch {
        await enqueuePdSync(db, "deal_update", {
          dealId: deal.pipedrive_deal_id,
          fields: { owner_id: pdOwner },
        });
        writeThroughError = "Pipedrive busy — queued, will sync automatically";
      }
    }
    await db.from("crm_activities").insert({
      deal_id: deal.id,
      type: "system",
      subject: newOwner ? "Owner reassigned" : "Owner unassigned (pool)",
      actor: user.email,
    });
  }

  // Categorized lost flow (Kyle 8/24): DNC / competitor / duplicate CLOSE
  // the deal; no-interest / no-contact / not-qualified RELEASE it to the
  // pool still open (unassigned + checkout ended → reprospect material).
  if (body.lostCategory) {
    const cat = body.lostCategory;
    const CATS: Record<string, string> = {
      dnc: "DNC — asked not to contact",
      no_interest: "No interest",
      no_contact: "No contact made",
      competitor: "Competitor purchase",
      not_qualified: "Not qualified",
      duplicate: "Duplicate deal",
    };
    const label = CATS[cat.key ?? ""];
    if (!label) return NextResponse.json({ error: "bad lost category" }, { status: 400 });
    const detail = (cat.detail ?? "").trim();
    if (cat.key === "competitor" && !(cat.competitor ?? "").trim()) {
      return NextResponse.json({ error: "competitor name required" }, { status: 400 });
    }

    if (cat.key === "dnc" && deal.contact_id) {
      // Respected system-wide: intake skips, lists/dialer exclude.
      await db.from("crm_contacts").update({ dnc: true, updated_at: new Date().toISOString() }).eq("id", deal.contact_id);
      await db.from("crm_activities").insert({
        deal_id: deal.id,
        contact_id: deal.contact_id,
        type: "system",
        subject: "🚫 Contact marked Do-Not-Contact",
        actor: user.email,
      });
    }

    if (["no_interest", "no_contact", "not_qualified"].includes(cat.key!)) {
      // Stamp pool_released_at + reason so the sprint-list cooldown covers deals
      // released this way even when they never had a checkout row (an owned deal
      // marked lost-to-pool otherwise leaves no release signal), so a resurfaced
      // deal can flag "Previously marked lost — <reason>", and so the extra
      // safeguard (30d cooldown AND a fresh hot signal) can gate it.
      const nowIso = new Date().toISOString();
      const releaseReason = `${label}${detail ? ` — ${detail}` : ""}`;
      await db
        .from("crm_deals")
        .update({ owner_pipedrive_id: null, pool_released_at: nowIso, pool_released_reason: releaseReason, updated_at: nowIso })
        .eq("id", deal.id);
      await db.from("crm_reprospect_checkouts").update({ released_at: nowIso }).eq("deal_id", deal.id).is("released_at", null);
      if (canWriteThrough) {
        try {
          await updateDealStage(deal.pipedrive_deal_id!, { owner_id: 24723797 });
        } catch {
          await enqueuePdSync(db, "deal_update", { dealId: deal.pipedrive_deal_id, fields: { owner_id: 24723797 } });
        }
      }
      await db.from("crm_activities").insert({
        deal_id: deal.id,
        type: "system",
        subject: `Released to pool — ${label}${detail ? `: ${detail}` : ""}`,
        actor: user.email,
      });
    } else {
      // Closing category → the normal lost path below, with a structured reason.
      body.status = "lost";
      body.lostReason =
        cat.key === "competitor"
          ? `Competitor purchase — ${cat.competitor!.trim()}${detail ? ` (${detail})` : ""}`
          : `${label}${detail ? ` — ${detail}` : ""}`;
    }
  }

  // Edit the sale date on an already-won deal.
  if (body.soldAt !== undefined && !body.status) {
    if (body.soldAt && !Number.isFinite(Date.parse(body.soldAt))) return NextResponse.json({ error: "bad soldAt" }, { status: 400 });
    await db.from("crm_deals").update({ sold_at: body.soldAt ? new Date(body.soldAt).toISOString() : null, sold_source: body.soldAt ? "manual" : null, updated_at: new Date().toISOString() }).eq("id", deal.id);
    await db.from("crm_activities").insert({ deal_id: deal.id, contact_id: deal.contact_id, type: "system", subject: `🗓 Sale date set to ${body.soldAt ? new Date(body.soldAt).toLocaleDateString("en-US", { timeZone: "America/Los_Angeles" }) : "—"}`, actor: user.email, occurred_at: new Date().toISOString() });
  }

  if (body.stageId || body.status) {
    const update: Record<string, unknown> = { updated_at: new Date().toISOString() };
    let pdStageId: number | null = null;
    if (body.stageId) {
      const { data: stage } = await db
        .from("crm_stages")
        .select("id, pipedrive_stage_id")
        .eq("id", body.stageId)
        .maybeSingle();
      if (!stage) return NextResponse.json({ error: "stage not found" }, { status: 400 });
      update.stage_id = stage.id;
      update.stage_changed_at = new Date().toISOString();
      pdStageId = stage.pipedrive_stage_id;
    }
    if (body.status) {
      if (!["open", "won", "lost"].includes(body.status)) {
        return NextResponse.json({ error: "bad status" }, { status: 400 });
      }
      update.status = body.status;
      if (body.status === "won") {
        update.won_at = new Date().toISOString();
        // Sale date (12/8): the rep's pick, else the contact's first ≥$5k Shopify order in the last 180 days, else now.
        const picked = body.soldAt && Number.isFinite(Date.parse(body.soldAt)) ? new Date(body.soldAt).toISOString() : null;
        let detected: string | null = null;
        if (!picked && deal.contact_id) {
          const { data: s } = await db.rpc("shopify_sale_for_contact", { p_contact_id: deal.contact_id, p_before: new Date().toISOString() });
          detected = (Array.isArray(s) ? s[0]?.created_at : null) ?? null;
        }
        update.sold_at = picked ?? detected ?? update.won_at;
        update.sold_source = picked ? "manual" : detected ? "shopify" : "won_at";
      }
      if (body.status === "lost") {
        update.lost_at = new Date().toISOString();
        if (body.lostReason?.trim()) update.lost_reason = body.lostReason.trim();
      }
    }
    const { error } = await db.from("crm_deals").update(update).eq("id", deal.id);
    if (error) return NextResponse.json({ error: "db error" }, { status: 500 });
    const pdFields = {
      stage_id: pdStageId ?? undefined,
      status: body.status,
      lost_reason: body.status === "lost" ? body.lostReason?.trim() || undefined : undefined,
    };
    if (canWriteThrough) {
      try {
        await updateDealStage(deal.pipedrive_deal_id!, pdFields);
      } catch {
        await enqueuePdSync(db, "deal_update", { dealId: deal.pipedrive_deal_id, fields: pdFields });
        writeThroughError = "Pipedrive busy — queued, will sync automatically";
      }
    }
    await db.from("crm_activities").insert({
      deal_id: deal.id,
      type: "system",
      subject: body.status
        ? `Marked ${body.status}${body.lostReason ? ` — ${body.lostReason.trim()}` : ""}`
        : "Stage changed",
      actor: user.email,
    });
    // Marking a reprospecting-pool deal lost ends its 3-day hold.
    if (body.status === "lost") {
      await resolveReprospect(db, {
        crmDealId: deal.id,
        repEmail: user.email,
        repPipedriveId: user.pipedriveUserId,
        event: "lost",
      });
      // A competitor purchase is about the PERSON, not this deal: close the
      // contact's other open deals too, whoever owns them, so a duplicate
      // under another rep doesn't resurface on a sprint list weeks later
      // (Kyle 10/15: Meghan — Jesse closed one deal, Jackson still had the other).
      if (deal.contact_id && /^competitor purchase/i.test(body.lostReason ?? "")) {
        const { data: sibs } = await db.from("crm_deals").select("id, title, owner_pipedrive_id").eq("contact_id", deal.contact_id).eq("status", "open").neq("id", deal.id);
        for (const sib of sibs ?? []) {
          const now = new Date().toISOString();
          await db.from("crm_deals").update({ status: "lost", lost_at: now, lost_reason: `${body.lostReason!.trim()} (closed with "${deal.title}")`, updated_at: now }).eq("id", sib.id);
          // The system line on the sibling @mentions its owner (bell notification) when it's someone else's deal.
          let mentions: string[] = [];
          if (sib.owner_pipedrive_id != null && sib.owner_pipedrive_id !== user.pipedriveUserId) {
            const { data: r } = await db.from("reps").select("email").eq("pipedrive_user_id", sib.owner_pipedrive_id).maybeSingle();
            if (r?.email) mentions = [r.email];
          }
          await db.from("crm_activities").insert({
            deal_id: sib.id, type: mentions.length ? "note" : "system",
            subject: `Marked lost — ${body.lostReason!.trim()} (same person as "${deal.title}")`,
            body: mentions.length ? `@${mentions[0].split("@")[0]} ${user.email.split("@")[0]} marked "${deal.title}" lost as a competitor purchase — same person, so this deal was closed with it.` : null,
            actor: user.email, occurred_at: now, meta: mentions.length ? { mentions } : {},
          });
        }
      }
    }
  }

  return NextResponse.json({ ok: true, writeThroughError });
}
