import { NextRequest, NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase";
import { getSessionUser } from "@/lib/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Context rail for a text conversation: who this is, their deal, what's open,
 * what we last talked about, and the links a rep reaches for mid-thread.
 *   GET ?phone=+1…  (optional &deal=<id> to pin a specific deal)
 */
export async function GET(req: NextRequest) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const phone = req.nextUrl.searchParams.get("phone");
  if (!phone) return NextResponse.json({ error: "phone required" }, { status: 400 });
  const db = supabaseAdmin();

  const [{ data: contactHit }, { data: ownerRows }] = await Promise.all([
    db.from("crm_contacts").select("id, name, first_name, emails, phones, dnc, sms_consent, tz_offset").contains("phones", JSON.stringify([{ e164: phone }])).limit(1).maybeSingle(),
    db.rpc("owner_by_phone", { p_phone: phone }),
  ]);
  const ownerRow = Array.isArray(ownerRows) ? ownerRows[0] : null;
  // Camper owner (Demo Finder data): shown in the rail even when the CRM has no contact for this number.
  let contact = contactHit;
  if (!contact && ownerRow?.contact_id) {
    const { data } = await db.from("crm_contacts").select("id, name, first_name, emails, phones, dnc, sms_consent, tz_offset").eq("id", ownerRow.contact_id).maybeSingle();
    contact = data;
  }
  const owner = ownerRow ? { name: ownerRow.name, version: ownerRow.version, order: ownerRow.camper_order_name, orderAt: ownerRow.camper_order_at, city: ownerRow.city, state: ownerRow.state } : null;
  if (!contact) return NextResponse.json({ contact: null, deal: null, owner });

  const pinned = req.nextUrl.searchParams.get("deal");
  let dealQ = db.from("crm_deals").select("id, title, status, value_cents, truck_model, owner_email, owner_pipedrive_id, created_at, stage_id, source_id, crm_stages ( name ), deal_sources ( name )").eq("contact_id", contact.id);
  dealQ = pinned ? dealQ.eq("id", pinned) : dealQ.order("status", { ascending: true }).order("updated_at", { ascending: false });
  const { data: deal } = await dealQ.limit(1).maybeSingle();
  if (!deal) return NextResponse.json({ contact: { id: contact.id, name: contact.name, dnc: contact.dnc, smsConsent: contact.sms_consent }, deal: null, owner });

  const d: any = deal;
  const [{ data: ownerRep }, { data: tasks }, { data: lastCall }, { data: enr }, { data: quotes }, { data: lastReview }, links] = await Promise.all([
    d.owner_email ? db.from("reps").select("name").eq("email", d.owner_email).maybeSingle() : db.from("reps").select("name").eq("pipedrive_user_id", d.owner_pipedrive_id ?? -1).maybeSingle(),
    db.from("crm_activities").select("id, type, subject, due_at").eq("deal_id", d.id).not("due_at", "is", null).is("done_at", null).order("due_at").limit(4),
    db.from("call_events").select("started_at, direction, duration_s, classification, disposition").eq("crm_deal_id", d.id).order("started_at", { ascending: false }).limit(1).maybeSingle(),
    db.from("campaign_enrollments").select("status, current_step, next_step_at, campaigns ( name )").eq("deal_id", d.id).eq("status", "active").limit(1).maybeSingle(),
    db.from("ops_quotes").select("quote_number, ops_stage, total_cents, subtotal_cents, link, paid_cents").eq("crm_deal_id", d.id).order("updated_at", { ascending: false }).limit(1),
    db.from("call_reviews").select("review, created_at").eq("deal_id", d.id).order("created_at", { ascending: false }).limit(1).maybeSingle(),
    import("@/lib/campaign-ai").then((m) => m.buyerLinks(db, d.id, d.owner_email ?? user.email)).catch(() => null),
  ]);
  const { data: profile } = await db.from("deal_profiles").select("summary, next_action, tags").eq("deal_id", d.id).maybeSingle();
  const rv: any = lastReview?.review ?? null;

  return NextResponse.json({
    owner,
    contact: { id: contact.id, name: contact.name, first: contact.first_name, dnc: contact.dnc, smsConsent: contact.sms_consent, tzOffset: contact.tz_offset, email: ((contact.emails as any[]) ?? []).find((e) => e.primary)?.value ?? ((contact.emails as any[]) ?? [])[0]?.value ?? null },
    deal: {
      id: d.id, title: d.title, status: d.status, value: d.value_cents, truck: d.truck_model, stage: d.crm_stages?.name ?? null, source: d.deal_sources?.name ?? null,
      owner: ownerRep?.name ?? (d.owner_email ? d.owner_email.split("@")[0] : null), createdAt: d.created_at,
    },
    tasks: (tasks ?? []).map((t: any) => ({ id: t.id, type: t.type, subject: t.subject, dueAt: t.due_at })),
    lastCall: lastCall ? { at: lastCall.started_at, direction: lastCall.direction, seconds: lastCall.duration_s, kind: lastCall.classification ?? lastCall.disposition } : null,
    lastCallSummary: rv?.summary ?? rv?.one_line ?? null,
    campaign: enr ? { name: (enr as any).campaigns?.name ?? "Campaign", step: enr.current_step + 1, nextAt: enr.next_step_at } : null,
    quote: quotes?.[0] ?? null,
    profile: profile ? { summary: profile.summary, nextAction: (profile.next_action as any)?.action ?? null, tags: profile.tags } : null,
    links: links ? { booking: links.bookingUrl, savedBuilds: links.savedBuilds, ownerFirst: links.ownerFirst } : null,
  });
}
