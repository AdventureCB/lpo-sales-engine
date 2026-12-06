import { NextRequest, NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase";
import { getSessionUser } from "@/lib/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** A session nobody ended is capped here (compute does the same) and closed on the next start/GET. */
const STALE_MS = 10 * 3_600_000;

/**
 * Away-from-desk timer (sidebar pinned button). One open session per rep.
 *   GET            → { eligible, current: { id, reason, note, startedAt } | null }
 *   POST { reason, note? } → start (ends any open one first)
 *   POST { end: true }     → end the open session
 */
async function closeStale(db: ReturnType<typeof supabaseAdmin>, email: string) {
  const { data: open } = await db.from("rep_desk_away").select("id, started_at").eq("rep_email", email).is("ended_at", null).maybeSingle();
  if (open && Date.now() - Date.parse(open.started_at) > STALE_MS) {
    await db.from("rep_desk_away").update({ ended_at: new Date(Date.parse(open.started_at) + STALE_MS).toISOString() }).eq("id", open.id);
    return null;
  }
  return open;
}

export async function GET() {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (!user.repId) return NextResponse.json({ eligible: false, current: null });
  const db = supabaseAdmin();
  const open = await closeStale(db, user.email);
  if (!open) return NextResponse.json({ eligible: true, current: null });
  const { data } = await db.from("rep_desk_away").select("id, reason, note, started_at").eq("id", open.id).maybeSingle();
  return NextResponse.json({ eligible: true, current: data ? { id: data.id, reason: data.reason, note: data.note, startedAt: data.started_at } : null });
}

export async function POST(req: NextRequest) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (!user.repId) return NextResponse.json({ error: "no rep profile" }, { status: 400 });
  let body: { reason?: string; note?: string; end?: boolean } = {};
  try { body = await req.json(); } catch {}
  const db = supabaseAdmin();
  const now = new Date().toISOString();
  if (body.end) {
    await db.from("rep_desk_away").update({ ended_at: now }).eq("rep_email", user.email).is("ended_at", null);
    return NextResponse.json({ ok: true, current: null });
  }
  const reason = body.reason;
  if (reason !== "meeting" && reason !== "showroom" && reason !== "other") return NextResponse.json({ error: "reason required" }, { status: 400 });
  const note = (body.note ?? "").trim().slice(0, 140) || null;
  if (reason === "other" && !note) return NextResponse.json({ error: "say what you're doing" }, { status: 400 });
  await db.from("rep_desk_away").update({ ended_at: now }).eq("rep_email", user.email).is("ended_at", null);
  const { data, error } = await db.from("rep_desk_away").insert({ rep_email: user.email, reason, note, started_at: now }).select("id, reason, note, started_at").single();
  if (error || !data) return NextResponse.json({ error: "db error" }, { status: 500 });
  return NextResponse.json({ ok: true, current: { id: data.id, reason: data.reason, note: data.note, startedAt: data.started_at } });
}
