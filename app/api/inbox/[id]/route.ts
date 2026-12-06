import { NextRequest, NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase";
import { getSessionUser } from "@/lib/auth";
import { linkTicketToDeal, repAuth, replyToTicket, syncTicket, updateTicket, whoAmI } from "@/lib/gorgias";
import { processIntake, type IntakeSource } from "@/lib/intake";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

type Ctx = { params: Promise<{ id: string }> };

/** One ticket: mirror row, messages, the linked deal/contact, and (unlinked) deal candidates by the sender's name. */
export async function GET(_req: NextRequest, ctx: Ctx) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const id = Number((await ctx.params).id);
  if (!Number.isFinite(id)) return NextResponse.json({ error: "bad id" }, { status: 400 });
  const db = supabaseAdmin();
  const [{ data: t }, { data: msgs }, keyAuth] = await Promise.all([
    db.from("gorgias_tickets").select("*").eq("id", id).maybeSingle(),
    db.from("gorgias_messages").select("id, from_agent, public, channel, sender_email, sender_name, sender_user_email, receiver_email, subject, body_text, body_html, attachments, created_at, sent_at, failed_at").eq("ticket_id", id).order("created_at"),
    repAuth(db, user.email),
  ]);
  if (!t) return NextResponse.json({ error: "not found" }, { status: 404 });
  let deal: any = null, contact: any = null, candidates: any[] = [];
  if (t.deal_id) {
    const { data } = await db.from("crm_deals").select("id, title, status, value_cents, owner_email, owner_pipedrive_id, truck_model, created_at, crm_stages ( name ), deal_sources ( name )").eq("id", t.deal_id).maybeSingle();
    deal = data;
  }
  if (t.contact_id) {
    const { data } = await db.from("crm_contacts").select("id, name, emails, phones, dnc, sms_consent").eq("id", t.contact_id).maybeSingle();
    contact = data;
  } else if (t.customer_name || t.customer_email) {
    const needle = (t.customer_name ?? t.customer_email.split("@")[0]).split(/\s+/)[0];
    const { data } = await db.from("crm_deals").select("id, title, status, owner_email, crm_contacts ( name, emails )").ilike("title", `%${needle}%`).order("updated_at", { ascending: false }).limit(8);
    candidates = data ?? [];
  }
  let owner: { name: string; email: string } | null = null;
  if (deal?.owner_pipedrive_id || deal?.owner_email) {
    const q = db.from("reps").select("name, email");
    const { data: r } = await (deal.owner_email ? q.eq("email", deal.owner_email) : q.eq("pipedrive_user_id", deal.owner_pipedrive_id)).maybeSingle();
    owner = r ?? null;
  }
  return NextResponse.json({
    ticket: { ...t, raw: undefined },
    messages: msgs ?? [],
    deal: deal ? { id: deal.id, title: deal.title, status: deal.status, valueCents: deal.value_cents, truck: deal.truck_model, stage: deal.crm_stages?.name ?? null, source: deal.deal_sources?.name ?? null, owner, createdAt: deal.created_at } : null,
    contact,
    candidates: candidates.map((c: any) => ({ id: c.id, title: c.title, status: c.status, owner: c.owner_email, contact: c.crm_contacts?.name ?? null })),
    canReplyAsMe: !!keyAuth,
  });
}

/**
 * Actions: { action: "reply", body, close? } · { action: "note", body } ·
 * { action: "close" | "reopen" } · { action: "assign_me" } · { action: "link", dealId }
 * · { action: "create_deal" } · { action: "sync" }
 */
export async function POST(req: NextRequest, ctx: Ctx) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const id = Number((await ctx.params).id);
  if (!Number.isFinite(id)) return NextResponse.json({ error: "bad id" }, { status: 400 });
  let b: { action?: string; body?: string; close?: boolean; dealId?: string | null } = {};
  try { b = await req.json(); } catch {}
  const db = supabaseAdmin();
  try {
    switch (b.action) {
      case "reply": {
        if (!b.body?.trim()) return NextResponse.json({ error: "empty reply" }, { status: 400 });
        const r = await replyToTicket(db, { ticketId: id, repEmail: user.email, bodyText: b.body, close: !!b.close });
        return NextResponse.json({ ok: true, ...r, note: r.asAgent !== user.email ? "Sent with the shared account key — add your own Gorgias key in My Profile so replies carry your name." : undefined });
      }
      case "note": {
        if (!b.body?.trim()) return NextResponse.json({ error: "empty note" }, { status: 400 });
        const r = await replyToTicket(db, { ticketId: id, repEmail: user.email, bodyText: b.body, internal: true });
        return NextResponse.json({ ok: true, ...r });
      }
      case "close": await updateTicket(db, id, { status: "closed" }, user.email); return NextResponse.json({ ok: true });
      case "reopen": await updateTicket(db, id, { status: "open" }, user.email); return NextResponse.json({ ok: true });
      case "assign_me": {
        const auth = await repAuth(db, user.email);
        if (!auth) return NextResponse.json({ error: "Add your Gorgias API key in My Profile first" }, { status: 400 });
        const me = await whoAmI(auth);
        await updateTicket(db, id, { assigneeUserId: me.id }, user.email);
        return NextResponse.json({ ok: true });
      }
      case "link": {
        if (b.dealId === undefined) return NextResponse.json({ error: "dealId required" }, { status: 400 });
        await linkTicketToDeal(db, id, b.dealId);
        return NextResponse.json({ ok: true });
      }
      case "create_deal": {
        const { data: t } = await db.from("gorgias_tickets").select("id, subject, customer_email, customer_name, excerpt, created_at").eq("id", id).maybeSingle();
        if (!t?.customer_email) return NextResponse.json({ error: "no customer email on this ticket" }, { status: 400 });
        const { data: src } = await db.from("intake_sources").select("*").eq("adapter", "gorgias").eq("enabled", true).limit(1).maybeSingle();
        if (!src) return NextResponse.json({ error: "gorgias intake engine is off" }, { status: 400 });
        const r = await processIntake(db, src as IntakeSource, { externalId: `ticket:${t.id}:manual:${Date.now()}`, email: t.customer_email, name: t.customer_name ?? t.customer_email.split("@")[0], note: [t.subject ? `Subject: ${t.subject}` : null, t.excerpt].filter(Boolean).join("\n\n"), occurredAt: t.created_at, meta: { gorgias_ticket_id: t.id, by: user.email } });
        if (!r.dealId) return NextResponse.json({ error: `intake ${r.action}: ${r.detail ?? ""}` }, { status: 400 });
        await linkTicketToDeal(db, id, r.dealId);
        return NextResponse.json({ ok: true, dealId: r.dealId, how: r.action });
      }
      case "sync": { const r = await syncTicket(db, id, { relink: false }); return NextResponse.json({ ok: true, ...r }); }
      default: return NextResponse.json({ error: "unknown action" }, { status: 400 });
    }
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 502 });
  }
}
