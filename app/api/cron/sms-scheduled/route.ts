import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase";
import { isAuthorizedCron } from "@/lib/cron";
import { sendTrackedSms } from "@/lib/sms-send";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Every 5 minutes (pg_cron, migration 00200): deliver due scheduled texts.
 * Each row is claimed (pending → sent/failed) before sending so a slow
 * Telnyx call can't double-send on the next tick. A failed send keeps its
 * error on the row and shows in the thread as a failed schedule.
 */
export async function GET(req: Request) {
  if (!isAuthorizedCron(req)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const db = supabaseAdmin();
  const { data: due } = await db
    .from("sms_scheduled")
    .select("id, user_email, peer_phone, body, media, deal_id, contact_id, send_at")
    .eq("status", "pending")
    .lte("send_at", new Date().toISOString())
    .order("send_at")
    .limit(25);
  const out = { due: due?.length ?? 0, sent: 0, failed: 0 };
  for (const s of due ?? []) {
    // Claim: only proceed if we flipped it from pending ourselves.
    const { data: claimed } = await db.from("sms_scheduled").update({ status: "sent", sent_at: new Date().toISOString() }).eq("id", s.id).eq("status", "pending").select("id");
    if (!claimed?.length) continue;
    try {
      const r = await sendTrackedSms(db, {
        actorEmail: s.user_email, to: s.peer_phone, body: s.body ?? "", dealId: s.deal_id, contactId: s.contact_id,
        mediaUrls: Array.isArray(s.media) ? (s.media as string[]) : null, meta: { scheduled: true, scheduled_for: s.send_at },
      });
      await db.from("sms_scheduled").update({ sent_message_id: r.messageId }).eq("id", s.id);
      out.sent++;
    } catch (e) {
      await db.from("sms_scheduled").update({ status: "failed", error: (e instanceof Error ? e.message : String(e)).slice(0, 300) }).eq("id", s.id);
      out.failed++;
    }
  }
  return NextResponse.json({ ok: true, ...out });
}
