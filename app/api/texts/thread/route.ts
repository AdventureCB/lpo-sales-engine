import { NextRequest, NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase";
import { getSessionUser } from "@/lib/auth";
import { normalizePhone } from "@/lib/identity";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Full message history with one counterparty, oldest→newest. */
export async function GET(req: NextRequest) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const phone = normalizePhone(new URL(req.url).searchParams.get("phone"));
  if (!phone) return NextResponse.json({ error: "phone required" }, { status: 400 });

  const db = supabaseAdmin();
  const { data: rows, error } = await db
    .from("sms_messages")
    .select("id, rep_id, direction, status, our_number, body, media, sent_at")
    .eq("peer_phone", phone)
    .order("sent_at", { ascending: false })
    .limit(300);
  if (error) return NextResponse.json({ error: "db error" }, { status: 500 });

  // Pending scheduled sends ride along so the thread can show them as "⏰ sending Tue 9:00am".
  let sq = db.from("sms_scheduled").select("id, user_email, body, media, send_at, status, error").eq("peer_phone", phone).in("status", ["pending", "failed"]).gte("created_at", new Date(Date.now() - 14 * 86_400_000).toISOString()).order("send_at");
  if (user.role !== "admin") sq = sq.eq("user_email", user.email);
  const [{ data: reps }, { data: sched }] = await Promise.all([db.from("reps").select("id, name"), sq]);
  const repName = new Map((reps ?? []).map((r) => [r.id, r.name]));

  return NextResponse.json({
    scheduled: (sched ?? []).map((s) => ({ id: s.id, body: s.body, media: s.media, sendAt: s.send_at, status: s.status, error: s.error, mine: s.user_email === user.email })),
    messages: (rows ?? []).reverse().map((m) => ({
      id: m.id,
      direction: m.direction,
      status: m.status,
      body: m.body,
      media: (m as any).media ?? null,
      at: m.sent_at,
      rep: m.rep_id ? repName.get(m.rep_id) ?? null : null,
      ourNumber: m.our_number,
    })),
  });
}
