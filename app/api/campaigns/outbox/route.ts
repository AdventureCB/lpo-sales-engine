import { NextRequest, NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase";
import { getSessionUser } from "@/lib/auth";
import { sendDue } from "@/lib/campaigns";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Outbox — campaign sends awaiting approval (and recent history).
 *   GET ?scope=mine|team|rep:<email>   (team/rep = admin)
 *   POST {id, action: approve|skip|reject|redraft, subject?, body?, sendNow?}
 *     skip    → don't send this step, continue with the next
 *     reject  → don't send; this person leaves the campaign (same as stop)
 *     redraft → AI drafts only: throw this draft away, the AI writes another next pass
 *   POST {id, action: stop}            → stop the whole enrollment
 * Approver = the deal owner (the sender) or an admin.
 */
export async function GET(req: NextRequest) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const db = supabaseAdmin();
  const isAdmin = user.role === "admin";
  const url = new URL(req.url);
  const scope = url.searchParams.get("scope") ?? "mine";
  // Analytics window (summary + per-step): a COHORT of people enrolled in
  // [from, to]; their sends and replies follow them. Absent = all time.
  const parseDay = (v: string | null, end: boolean) => { if (!v || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return null; const t = Date.parse(`${v}T${end ? "23:59:59.999" : "00:00:00"}Z`); return Number.isFinite(t) ? t : null; };
  const winFrom = parseDay(url.searchParams.get("from"), false);
  const winTo = parseDay(url.searchParams.get("to"), true);
  // Queue = everything still waiting (draft/approved), however old — a draft
  // nobody approved for 15 days is still owed, and hiding it made the nav
  // pill say 99+ while the page said 0 (Kyle 12/31: 939 drafts from Oct–Dec
  // sat invisible). History (sent/failed/skipped) stays a 14-day window.
  const SEL = "id, enrollment_id, campaign_id, step_position, deal_id, contact_id, owner_email, channel, to_address, subject, body, generated_by, ai_meta, status, scheduled_for, approved_by, approved_at, edited, sent_at, error, created_at, campaigns ( name, mode ), crm_deals ( title, truck_model, crm_stages ( name ) ), crm_contacts ( name )";
  const scoped = (q2: any) => (!isAdmin || scope === "mine") ? q2.eq("owner_email", user.email) : scope.startsWith("rep:") ? q2.eq("owner_email", scope.slice(4)) : q2;
  const queue: any[] = [];
  for (let f = 0; ; f += 1000) {
    const { data: d, error } = await scoped(db.from("campaign_sends").select(SEL).in("status", ["draft", "approved"]).order("scheduled_for").range(f, f + 999));
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    queue.push(...(d ?? [])); if (!d || d.length < 1000) break;
  }
  const { data: hist, error } = await scoped(db.from("campaign_sends").select(SEL).in("status", ["sent", "failed", "skipped"]).gt("created_at", new Date(Date.now() - 14 * 86_400_000).toISOString()).order("sent_at", { ascending: false, nullsFirst: false }).limit(300));
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  const data = [...queue, ...(hist ?? [])];
  const enrollmentIds = [...new Set((data ?? []).map((s: any) => s.enrollment_id))];
  const { data: enrs } = enrollmentIds.length
    ? await db.from("campaign_enrollments").select("id, current_step, hold_reason, status").in("id", enrollmentIds)
    : { data: [] as any[] };
  const enrBy = new Map((enrs ?? []).map((e: any) => [e.id, e]));
  // Per-campaign summary (all time, same owner scope): enrollment states,
  // why people left, send counts, and email opens/clicks where tracked.
  const ownerFilter = !isAdmin || scope === "mine" ? user.email : scope.startsWith("rep:") ? scope.slice(4) : null;
  const pageAll = async (build: (f: number, t: number) => any) => {
    const all: any[] = [];
    for (let f = 0; ; f += 1000) { const { data: d } = await build(f, f + 999); all.push(...(d ?? [])); if (!d || d.length < 1000) break; }
    return all;
  };
  const [allEnrsRaw, allSendsRaw, camps, allSteps, repliesRaw] = await Promise.all([
    pageAll((f, t) => { let q2 = db.from("campaign_enrollments").select("id, campaign_id, status, exit_reason, enrolled_at, current_step").range(f, t); if (ownerFilter) q2 = q2.eq("owner_email", ownerFilter); return q2; }),
    pageAll((f, t) => { let q2 = db.from("campaign_sends").select("campaign_id, enrollment_id, step_position, channel, status, sent_at, track_token, edited, generated_by").range(f, t); if (ownerFilter) q2 = q2.eq("owner_email", ownerFilter); return q2; }),
    db.from("campaigns").select("id, name, channel, status, settings").neq("status", "archived").then((r) => r.data ?? []),
    db.from("campaign_steps").select("campaign_id, position, channel, delay_hours, content_kind, conditions").order("position").then((r) => (r.data ?? []) as any[]),
    // Real replies from the message stores (texts back / inbound email after
    // the first send), not exit reasons — see migration 00182.
    db.rpc("campaign_replies", { p_owner: ownerFilter, p_active_only: false }).then((r) => (r.data ?? []) as any[]),
  ]);
  const [allEnrs, allSends, replies] = (() => {
    if (winFrom == null && winTo == null) return [allEnrsRaw, allSendsRaw, repliesRaw] as const;
    const enrs = allEnrsRaw.filter((e: any) => { const t = Date.parse(e.enrolled_at ?? ""); return Number.isFinite(t) && (winFrom == null || t >= winFrom) && (winTo == null || t <= winTo); });
    const keep = new Set(enrs.map((e: any) => e.id));
    return [enrs, allSendsRaw.filter((x: any) => keep.has(x.enrollment_id)), repliesRaw.filter((r: any) => keep.has(r.enrollment_id))] as const;
  })();
  const repliedAt = new Map<string, string>(replies.map((r: any) => [r.enrollment_id, r.first_reply_at]));
  const tokens = allSends.map((x: any) => x.track_token).filter(Boolean);
  const opened = new Set<string>(), clicked = new Set<string>();
  for (let i = 0; i < tokens.length; i += 200) {
    const { data: tr } = await db.from("email_tracking").select("token, opens, clicks").in("token", tokens.slice(i, i + 200));
    for (const r of tr ?? []) { if ((r.opens ?? 0) > 0) opened.add(r.token); if ((r.clicks ?? 0) > 0) clicked.add(r.token); }
  }
  const bucket = (reason: string | null) => {
    const r = (reason ?? "").toLowerCase();
    if (r.includes("replied")) return "replied";
    if (/stop|opted out|declined|dnc|asked to stop/.test(r)) return "opted out";
    if (r.includes("checkout ended")) return "checkout ended";
    if (r.includes("contacted them") || r.includes("reassigned")) return "rep took over";
    if (r.startsWith("deal ")) return "deal closed";
    return "other";
  };
  const weekAgo = new Date(Date.now() - 7 * 86_400_000).toISOString();
  // Reply attribution per step: a reply belongs to the LAST step that had
  // been sent when it arrived (sends per enrollment, oldest first).
  const sentByEnr = new Map<string, { pos: number; at: string }[]>();
  for (const x of allSends as any[]) {
    if (x.status !== "sent" || !x.sent_at) continue;
    const arr = sentByEnr.get(x.enrollment_id) ?? [];
    arr.push({ pos: x.step_position, at: x.sent_at });
    sentByEnr.set(x.enrollment_id, arr);
  }
  const replyStep = new Map<string, number>();
  for (const [enrId, at] of repliedAt) {
    const arr = (sentByEnr.get(enrId) ?? []).filter((s) => s.at <= at).sort((a, b) => a.at.localeCompare(b.at));
    if (arr.length) replyStep.set(enrId, arr[arr.length - 1].pos);
  }
  const summary = (camps as any[]).map((c) => {
    const es = allEnrs.filter((e: any) => e.campaign_id === c.id);
    const ss = allSends.filter((x: any) => x.campaign_id === c.id);
    // Per-step funnel. "waitingHere" = active enrollments whose NEXT send is
    // this step (nothing drafted yet); "leftAfter" = exited with this as the
    // last step sent (replies excluded — those are the good exits).
    const steps = allSteps.filter((st) => st.campaign_id === c.id).map((st) => {
      const pos = st.position as number;
      const sx = ss.filter((x: any) => x.step_position === pos);
      const sent = sx.filter((x: any) => x.status === "sent");
      const ch = st.channel === "email" || st.channel === "sms" ? st.channel : c.channel;
      const leftAfter: Record<string, number> = {};
      for (const e of es.filter((e: any) => e.status === "exited" && e.current_step - 1 === pos)) {
        const b = bucket(e.exit_reason); if (b === "replied") continue; leftAfter[b] = (leftAfter[b] ?? 0) + 1;
      }
      return {
        position: pos, channel: ch, kind: st.content_kind === "prompt" ? "ai" : "written", delayHours: st.delay_hours,
        autoSend: st.content_kind !== "prompt" || (st.conditions?.auto_send ?? c.settings?.auto_send_ai ?? false) === true,
        reached: new Set(sx.map((x: any) => x.enrollment_id)).size,
        waitingHere: es.filter((e: any) => e.status === "active" && e.current_step === pos && !sx.some((x: any) => x.enrollment_id === e.id && ["draft", "approved"].includes(x.status))).length,
        awaiting: sx.filter((x: any) => x.status === "draft").length, scheduled: sx.filter((x: any) => x.status === "approved").length,
        sent: sent.length, sent7d: sent.filter((x: any) => (x.sent_at ?? "") >= weekAgo).length,
        failed: sx.filter((x: any) => x.status === "failed").length, skipped: sx.filter((x: any) => x.status === "skipped").length, rejected: sx.filter((x: any) => x.status === "rejected").length,
        edited: sent.filter((x: any) => x.edited).length,
        opened: ch === "email" ? sent.filter((x: any) => x.track_token && opened.has(x.track_token)).length : null,
        clicked: ch === "email" ? sent.filter((x: any) => x.track_token && clicked.has(x.track_token)).length : null,
        replied: [...replyStep.entries()].filter(([enrId, p]) => p === pos && es.some((e: any) => e.id === enrId)).length,
        leftAfter,
        completedAfter: pos === Math.max(...allSteps.filter((s2) => s2.campaign_id === c.id).map((s2) => s2.position)) ? es.filter((e: any) => e.status === "completed").length : null,
      };
    });
    const exits: Record<string, number> = {};
    for (const e of es.filter((e: any) => e.status === "exited")) { const b = bucket(e.exit_reason); exits[b] = (exits[b] ?? 0) + 1; }
    const sent = ss.filter((x: any) => x.status === "sent");
    return {
      id: c.id, name: c.name, channel: c.channel, status: c.status,
      enrolled: es.length, active: es.filter((e: any) => e.status === "active").length, completed: es.filter((e: any) => e.status === "completed").length,
      exits, replied: replies.filter((r: any) => r.campaign_id === c.id).length,
      awaiting: ss.filter((x: any) => x.status === "draft").length, scheduled: ss.filter((x: any) => x.status === "approved").length,
      sent: sent.length, sent7d: sent.filter((x: any) => (x.sent_at ?? "") >= weekAgo).length,
      failed: ss.filter((x: any) => x.status === "failed").length, skipped: ss.filter((x: any) => x.status === "skipped").length,
      opened: sent.filter((x: any) => x.track_token && opened.has(x.track_token)).length,
      clicked: sent.filter((x: any) => x.track_token && clicked.has(x.track_token)).length,
      steps,
    };
  }).filter((c) => c.enrolled > 0 || c.status === "active");

  let reps: { email: string; name: string }[] = [];
  if (isAdmin) {
    const { data: r } = await db.from("reps").select("email, name").eq("active", true).not("email", "is", null).order("sort_order");
    reps = (r ?? []) as any[];
  }
  return NextResponse.json({
    isAdmin,
    me: user.email,
    scope: isAdmin ? scope : "mine",
    reps,
    summary,
    window: winFrom == null && winTo == null ? null : { from: winFrom ? new Date(winFrom).toISOString().slice(0, 10) : null, to: winTo ? new Date(winTo).toISOString().slice(0, 10) : null, enrolled: allEnrs.length },
    items: (data ?? []).map((s: any) => ({
      id: s.id, enrollmentId: s.enrollment_id, campaignId: s.campaign_id, campaign: s.campaigns?.name ?? "", mode: s.campaigns?.mode ?? "macro",
      step: s.step_position + 1, dealId: s.deal_id, dealTitle: s.crm_deals?.title ?? null, stage: s.crm_deals?.crm_stages?.name ?? null, truck: s.crm_deals?.truck_model ?? null,
      contactName: s.crm_contacts?.name ?? null, owner: s.owner_email, channel: s.channel, to: s.to_address, subject: s.subject, body: s.body,
      generatedBy: s.generated_by, aiMeta: s.ai_meta, status: s.status, scheduledFor: s.scheduled_for, approvedBy: s.approved_by, approvedAt: s.approved_at,
      edited: s.edited, sentAt: s.sent_at, error: s.error, createdAt: s.created_at, enrollment: enrBy.get(s.enrollment_id) ?? null,
      repliedAt: repliedAt.get(s.enrollment_id) ?? null,
    })),
  });
}

export async function POST(req: NextRequest) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  let body: { id?: string; action?: string; subject?: string; body?: string; sendNow?: boolean };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid json" }, { status: 400 });
  }
  if (!body.id || !body.action) return NextResponse.json({ error: "id and action required" }, { status: 400 });
  const db = supabaseAdmin();
  const { data: s } = await db.from("campaign_sends").select("*").eq("id", body.id).maybeSingle();
  if (!s) return NextResponse.json({ error: "not found" }, { status: 404 });
  if (user.role !== "admin" && s.owner_email !== user.email) return NextResponse.json({ error: "Only the deal owner or an admin can approve this." }, { status: 403 });
  const now = new Date().toISOString();

  if (body.action === "stop") {
    await db.from("campaign_enrollments").update({ status: "exited", exited_at: now, exit_reason: `stopped by ${user.email.split("@")[0]}` }).eq("id", s.enrollment_id);
    await db.from("campaign_sends").update({ status: "skipped", error: "campaign stopped" }).eq("enrollment_id", s.enrollment_id).in("status", ["draft", "approved"]);
    await db.from("crm_activities").insert({ deal_id: s.deal_id, contact_id: s.contact_id, type: "system", subject: "📣 Campaign stopped from the Outbox", actor: user.email, occurred_at: now, meta: { campaign_id: s.campaign_id } });
    return NextResponse.json({ ok: true });
  }
  if (!["draft", "approved", "failed"].includes(s.status)) return NextResponse.json({ error: `already ${s.status}` }, { status: 409 });

  if (body.action === "skip" || body.action === "reject" || body.action === "redraft") {
    await db.from("campaign_sends").update({ status: body.action === "skip" ? "skipped" : "rejected", approved_by: user.email, approved_at: now }).eq("id", s.id);
    if ((body.action === "reject" || body.action === "redraft") && s.generated_by === "ai") {
      // Learning signal: a rejected AI draft is a 👎 for the critic.
      await db.from("draft_events").insert({
        deal_id: s.deal_id, kind: s.channel === "sms" ? "sms" : "email", theme_key: `campaign:${s.campaign_id}`, direction: `step ${s.step_position + 1}`, rep: s.owner_email,
        draft_body: String(s.body).slice(0, 4000), generated_at: s.created_at, thumbs: "down", thumbs_note: body.body?.trim() ? String(body.body).slice(0, 300) : "rejected in Outbox",
      }).then(() => {}, () => {});
    }
    if (body.action === "skip") {
      // Skip = move on to the next step without sending this one.
      const { data: next } = await db.from("campaign_steps").select("delay_hours").eq("campaign_id", s.campaign_id).eq("position", s.step_position + 1).maybeSingle();
      await db.from("campaign_enrollments").update({ current_step: s.step_position + 1, next_step_at: next ? new Date(Date.now() + next.delay_hours * 3_600_000).toISOString() : now, hold_reason: null }).eq("id", s.enrollment_id);
    } else if (body.action === "reject") {
      // Reject = this person doesn't get this campaign. Previously the
      // enrollment stayed active on the same step, so the engine simply
      // re-drafted it (a written step auto-approved itself again) and the
      // "rejected" message was back in the Outbox next pass (Jackson 10/28).
      // "redraft" keeps that behaviour on purpose, for AI drafts only.
      const reason = `rejected by ${user.email.split("@")[0]}`;
      await db.from("campaign_enrollments").update({ status: "exited", exited_at: now, exit_reason: reason, hold_reason: null }).eq("id", s.enrollment_id).eq("status", "active");
      await db.from("campaign_sends").update({ status: "skipped", error: `campaign exited: ${reason}` }).eq("enrollment_id", s.enrollment_id).in("status", ["draft", "approved"]);
      if (s.deal_id) {
        const { data: camp } = await db.from("campaigns").select("name").eq("id", s.campaign_id).maybeSingle();
        await db.from("crm_activities").insert({ deal_id: s.deal_id, contact_id: s.contact_id, type: "system", subject: `📣 Campaign "${camp?.name ?? ""}" ended — ${reason} in the Outbox`, actor: user.email, occurred_at: now, meta: { campaign_id: s.campaign_id } });
      }
    }
    return NextResponse.json({ ok: true });
  }

  if (body.action === "approve") {
    const subject = body.subject != null ? String(body.subject).trim().slice(0, 200) : s.subject;
    const text = body.body != null ? String(body.body).trim().slice(0, 20_000) : s.body;
    if (!text || (s.channel === "email" && !subject)) return NextResponse.json({ error: "subject and body required" }, { status: 400 });
    const edited = subject !== s.subject || text !== s.body;
    const scheduledFor = body.sendNow || !s.scheduled_for || Date.parse(s.scheduled_for) < Date.now() ? now : s.scheduled_for;
    await db
      .from("campaign_sends")
      .update({ status: "approved", subject, body: text, edited: edited || s.edited, original_body: s.original_body ?? (edited ? s.body : null), approved_by: user.email, approved_at: now, scheduled_for: scheduledFor, error: null })
      .eq("id", s.id);
    if (body.sendNow) {
      const r = await sendDue(db, { limit: 5 });
      return NextResponse.json({ ok: true, ...r });
    }
    return NextResponse.json({ ok: true, scheduledFor });
  }
  return NextResponse.json({ error: "unknown action" }, { status: 400 });
}
