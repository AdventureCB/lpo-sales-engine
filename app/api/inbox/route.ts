import { NextRequest, NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase";
import { getSessionUser } from "@/lib/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Email inbox (team@ via Gorgias) — ticket list from the mirror.
 *   ?view=open|closed|all   ?mine=1 (deals I own / tickets assigned to me)   ?q=
 * Reps see everything on team@ (it's a shared inbox); "mine" narrows.
 */
export async function GET(req: NextRequest) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const p = req.nextUrl.searchParams;
  const view = p.get("view") ?? "open";
  const q = (p.get("q") ?? "").trim().toLowerCase();
  const db = supabaseAdmin();
  let sel = db
    .from("gorgias_tickets")
    .select("id, subject, status, channel, customer_email, customer_name, assignee_email, assignee_name, tags, excerpt, messages_count, last_message_at, last_received_at, last_sent_at, created_at, closed_at, contact_id, deal_id, match_kind, ai_class, crm_deals:deal_id ( id, title, status, owner_email, owner_pipedrive_id )")
    .eq("trashed", false)
    .order("last_message_at", { ascending: false })
    .limit(400);
  if (view === "open") sel = sel.eq("status", "open");
  else if (view === "closed") sel = sel.eq("status", "closed");
  if (q) sel = sel.or(`subject.ilike.%${q}%,customer_email.ilike.%${q}%,customer_name.ilike.%${q}%,excerpt.ilike.%${q}%`);
  const { data, error } = await sel;
  if (error) return NextResponse.json({ error: "db error" }, { status: 500 });
  const [{ data: s }, { data: reps }] = await Promise.all([
    db.from("gorgias_settings").select("setup_at, last_reconcile_at, reply_from_address").eq("id", true).maybeSingle(),
    db.from("reps").select("name, email, pipedrive_user_id"),
  ]);
  const repByPd = new Map((reps ?? []).map((r) => [Number(r.pipedrive_user_id), r]));
  const repByEmail = new Map((reps ?? []).map((r) => [r.email, r]));
  const tickets = (data ?? []).map((t: any) => {
    const rep = t.crm_deals?.owner_email ? repByEmail.get(t.crm_deals.owner_email) : t.crm_deals?.owner_pipedrive_id ? repByPd.get(Number(t.crm_deals.owner_pipedrive_id)) : null;
    const owner = rep?.email ?? t.crm_deals?.owner_email ?? null;
    return {
      id: t.id, subject: t.subject, status: t.status, channel: t.channel,
      customerEmail: t.customer_email, customerName: t.customer_name,
      assignee: t.assignee_name ?? t.assignee_email ?? null, assigneeEmail: t.assignee_email ?? null,
      tags: t.tags ?? [], excerpt: t.excerpt, count: t.messages_count,
      lastAt: t.last_message_at, lastReceivedAt: t.last_received_at, lastSentAt: t.last_sent_at, createdAt: t.created_at, closedAt: t.closed_at,
      needsReply: t.status === "open" && !!t.last_received_at && (!t.last_sent_at || t.last_received_at > t.last_sent_at),
      contactId: t.contact_id, dealId: t.deal_id, dealTitle: t.crm_deals?.title ?? null, dealStatus: t.crm_deals?.status ?? null,
      owner: rep?.name ?? owner, ownerEmail: owner, matchKind: t.match_kind, aiClass: t.ai_class ?? null,
      noise: !t.deal_id && ["vendor_solicitation", "automated_notification", "spam", "internal"].includes(t.ai_class ?? ""),
      mine: owner === user.email || t.assignee_email === user.email,
    };
  });
  return NextResponse.json({ tickets: p.get("mine") === "1" ? tickets.filter((t) => t.mine) : tickets, settings: s ?? null, me: user.email });
}
