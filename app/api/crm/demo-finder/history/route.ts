import { NextRequest, NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase";
import { getSessionUser } from "@/lib/auth";
import { normalizeEmail, normalizePhone } from "@/lib/identity";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Demo Finder — past texts + emails with a camper owner, newest first, so a
 * rep can see what's already been said before asking them to host a demo.
 *   GET ?id=<camper_owners.id>
 * Texts come from sms_messages (keyed by the owner's phone); emails from
 * crm_activities type=email on any CRM contact carrying the owner's phone or
 * email (camper_owners.contact_id when linked, else matched here).
 */
export async function GET(req: NextRequest) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const id = new URL(req.url).searchParams.get("id");
  if (!id) return NextResponse.json({ error: "id required" }, { status: 400 });
  const db = supabaseAdmin();
  const { data: owner } = await db.from("camper_owners").select("id, name, email, phone, contact_id").eq("id", id).maybeSingle();
  if (!owner) return NextResponse.json({ error: "not found" }, { status: 404 });

  const phone = normalizePhone(owner.phone);
  const email = normalizeEmail(owner.email);
  const contactIds = new Set<string>();
  if (owner.contact_id) contactIds.add(owner.contact_id);
  const [byPhone, byEmail] = await Promise.all([
    phone ? db.from("crm_contacts").select("id").contains("phones", JSON.stringify([{ e164: phone }])).limit(5) : Promise.resolve({ data: [] as any[] }),
    email ? db.from("crm_contacts").select("id").contains("emails", JSON.stringify([{ value: email }])).limit(5) : Promise.resolve({ data: [] as any[] }),
  ]);
  for (const r of [...(byPhone.data ?? []), ...(byEmail.data ?? [])]) contactIds.add(r.id);
  const ids = [...contactIds];

  const [sms, emails, reps] = await Promise.all([
    phone
      ? db.from("sms_messages").select("id, rep_id, direction, status, body, media, sent_at").eq("peer_phone", phone).order("sent_at", { ascending: false }).limit(100)
      : Promise.resolve({ data: [] as any[] }),
    ids.length
      ? db.from("crm_activities").select("id, subject, body, actor, occurred_at, meta").in("contact_id", ids).eq("type", "email").order("occurred_at", { ascending: false }).limit(60)
      : Promise.resolve({ data: [] as any[] }),
    db.from("reps").select("id, name, email"),
  ]);
  const repById = new Map((reps.data ?? []).map((r: any) => [r.id, r.name]));
  const repByEmail = new Map((reps.data ?? []).map((r: any) => [String(r.email ?? "").toLowerCase(), r.name]));
  const short = (e: string | null | undefined) => (e ? repByEmail.get(e.toLowerCase()) ?? e.split("@")[0] : null);

  const items = [
    ...(sms.data ?? []).map((m: any) => ({
      id: `sms:${m.id}`, kind: "sms" as const, // sms_messages uses incoming/outgoing (migration 00031) — map, don't assume.
      direction: m.direction === "incoming" || m.direction === "inbound" ? "inbound" : "outbound", at: m.sent_at,
      rep: m.rep_id ? repById.get(m.rep_id) ?? null : null, subject: null as string | null,
      body: m.body ?? (Array.isArray(m.media) && m.media.length ? "📎 media" : ""), status: m.status ?? null,
    })),
    ...(emails.data ?? []).map((a: any) => {
      const inbound = a.meta?.direction === "inbound" || String(a.subject ?? "").startsWith("📥");
      return {
        id: `email:${a.id}`, kind: "email" as const, direction: inbound ? "inbound" : "outbound", at: a.occurred_at,
        rep: inbound ? short(a.meta?.mailbox) : short(a.actor), subject: String(a.subject ?? "").replace(/^(📥|📤)\s*/, ""),
        body: a.body ? String(a.body).slice(0, 2000) : "", status: null as string | null,
      };
    }),
  ].sort((a, b) => String(b.at ?? "").localeCompare(String(a.at ?? "")));

  return NextResponse.json({ phone, contactIds: ids, counts: { sms: (sms.data ?? []).length, email: (emails.data ?? []).length }, items });
}
