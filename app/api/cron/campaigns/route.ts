import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase";
import { isAuthorizedCron } from "@/lib/cron";
import { advanceEnrollments, evaluateStateTriggers, sendDue, sweepReplies } from "@/lib/campaigns";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

/** Campaign engine tick (every 15 min): auto-enroll → draft next steps → send approved+due. */
export async function GET(req: Request) {
  if (!isAuthorizedCron(req)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const db = supabaseAdmin();
  const t0 = Date.now();
  // Replies first (so a queued step never goes to someone who just wrote
  // back), then send (due messages must never wait on enrollment work), then
  // enroll and draft inside a time budget — the rest carries to the next pass.
  // Per-stage timings land in the result so a slow pass can be read from
  // crm_sync_state.campaigns_last_run instead of guessed at.
  const timing: Record<string, number> = {};
  const timed = async <T,>(k: string, f: () => Promise<T>): Promise<T> => { const s = Date.now(); try { return await f(); } finally { timing[k] = Date.now() - s; } };
  const replies = await timed("replies", () => sweepReplies(db)).catch((e) => ({ error: e instanceof Error ? e.message : "reply sweep failed" }));
  // 40 per pass (was 25): a 350-person "send now" campaign clears in ~2h
  // instead of ~3.5h while staying far below Gmail's hourly comfort zone.
  const sent = await timed("send", () => sendDue(db, { limit: 40 })).catch((e) => ({ error: e instanceof Error ? e.message : "send failed" }));
  const triggers = await timed("triggers", () => evaluateStateTriggers(db, { deadline: t0 + 60_000, perCampaign: 25 })).catch((e) => ({ error: e instanceof Error ? e.message : "triggers failed" }));
  const advanced = await timed("advance", () => advanceEnrollments(db, { deadline: t0 + 105_000 })).catch((e) => ({ error: e instanceof Error ? e.message : "advance failed" }));
  const result = { at: new Date().toISOString(), ms: Date.now() - t0, timing, replies, sent, triggers, advanced };
  await db.from("crm_sync_state").upsert({ key: "campaigns_last_run", value: result, updated_at: result.at }, { onConflict: "key" });
  return NextResponse.json({ ok: true, ...result });
}
