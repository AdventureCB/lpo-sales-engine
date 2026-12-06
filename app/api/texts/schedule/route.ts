import { NextRequest, NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase";
import { getSessionUser } from "@/lib/auth";
import { normalizePhone } from "@/lib/identity";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Scheduled texts (Texts workspace "Send later"). Rows wait in sms_scheduled;
 * /api/cron/sms-scheduled delivers them every 5 minutes from the rep's own
 * Telnyx line. Reps see their own; admins see everyone's.
 *   GET    ?phone=            pending sends for one conversation
 *   POST   { to, body, mediaUrls?, crmDealId?, contactId?, sendAt }
 *   DELETE { id }             cancel (pending only)
 */
export async function GET(req: NextRequest) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const phone = normalizePhone(req.nextUrl.searchParams.get("phone"));
  if (!phone) return NextResponse.json({ error: "phone required" }, { status: 400 });
  let q = supabaseAdmin().from("sms_scheduled").select("id, user_email, body, media, send_at").eq("peer_phone", phone).eq("status", "pending").order("send_at");
  if (user.role !== "admin") q = q.eq("user_email", user.email);
  const { data } = await q;
  return NextResponse.json({ scheduled: (data ?? []).map((s) => ({ id: s.id, body: s.body, media: s.media, sendAt: s.send_at, mine: s.user_email === user.email })) });
}

export async function POST(req: NextRequest) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  let body: { to?: string; body?: string; mediaUrls?: string[]; crmDealId?: string | null; contactId?: string | null; sendAt?: string } = {};
  try { body = await req.json(); } catch {}
  const to = normalizePhone(body.to ?? null);
  const text = (body.body ?? "").trim();
  const media = (body.mediaUrls ?? []).filter((u) => typeof u === "string" && u.startsWith("https://")).slice(0, 5);
  const sendAt = Date.parse(body.sendAt ?? "");
  if (!to || (!text && !media.length)) return NextResponse.json({ error: "to and body (or an image) required" }, { status: 400 });
  if (!Number.isFinite(sendAt) || sendAt < Date.now() - 60_000) return NextResponse.json({ error: "pick a time in the future" }, { status: 400 });
  if (sendAt > Date.now() + 30 * 86_400_000) return NextResponse.json({ error: "no more than 30 days out" }, { status: 400 });
  const db = supabaseAdmin();
  // Only Telnyx lines can send server-side; say so now rather than failing at 9am.
  const { data: rep } = await db.from("reps").select("telnyx_number").eq("email", user.email).maybeSingle();
  if (!rep?.telnyx_number) return NextResponse.json({ error: "Scheduling needs a Telnyx line on your account" }, { status: 400 });
  const { data, error } = await db
    .from("sms_scheduled")
    .insert({ user_email: user.email, peer_phone: to, body: text || null, media: media.length ? media : null, deal_id: body.crmDealId ?? null, contact_id: body.contactId ?? null, send_at: new Date(sendAt).toISOString() })
    .select("id, body, media, send_at")
    .single();
  if (error || !data) return NextResponse.json({ error: "db error" }, { status: 500 });
  return NextResponse.json({ ok: true, scheduled: { id: data.id, body: data.body, media: data.media, sendAt: data.send_at, mine: true } });
}

export async function DELETE(req: NextRequest) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  let body: { id?: string } = {};
  try { body = await req.json(); } catch {}
  if (!body.id) return NextResponse.json({ error: "id required" }, { status: 400 });
  let q = supabaseAdmin().from("sms_scheduled").update({ status: "cancelled" }).eq("id", body.id).eq("status", "pending");
  if (user.role !== "admin") q = q.eq("user_email", user.email);
  const { error } = await q;
  if (error) return NextResponse.json({ error: "db error" }, { status: 500 });
  return NextResponse.json({ ok: true });
}
