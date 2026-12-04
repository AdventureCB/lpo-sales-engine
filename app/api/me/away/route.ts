import { NextRequest, NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase";
import { getSessionUser } from "@/lib/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * A rep's own Away (PTO / sick) switch. While away: skipped by every intake
 * engine's rotation and the shared booking link; away days excluded from the
 * routing-weight window; share frozen until return.
 *   GET  → current/upcoming away ranges + untouched new leads (for the redistribute hint)
 *   POST { start, end?, reason? } | { clearId }
 * Admins pass ?rep=<rep id> / {repId} to act for someone else.
 */
async function target(req: NextRequest, user: any, body?: any): Promise<string | null> {
  const asked = body?.repId ?? new URL(req.url).searchParams.get("rep");
  if (asked && user.role === "admin") return String(asked);
  return user.repId ?? null;
}

export async function GET(req: NextRequest) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const repId = await target(req, user);
  if (!repId) return NextResponse.json({ away: [], untouched: 0 });
  const db = supabaseAdmin();
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles" }).format(new Date());
  const [{ data: away }, { data: rep }] = await Promise.all([
    db.from("rep_away").select("id, start_date, end_date, reason, set_by, created_at").eq("rep_id", repId).is("cleared_at", null).or(`end_date.is.null,end_date.gte.${today}`).order("start_date"),
    db.from("reps").select("pipedrive_user_id").eq("id", repId).maybeSingle(),
  ]);
  let untouched = 0;
  if (rep?.pipedrive_user_id != null) {
    const { data: b } = await db.rpc("routing_backlog", { p_days: 7 });
    untouched = Number(((b ?? []) as any[]).find((x) => x.rep_id === repId)?.untouched ?? 0);
  }
  return NextResponse.json({ repId, today, away: away ?? [], untouched });
}

export async function POST(req: NextRequest) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  let body: { start?: string; end?: string | null; reason?: string; clearId?: string; repId?: string } = {};
  try { body = await req.json(); } catch {}
  const repId = await target(req, user, body);
  if (!repId) return NextResponse.json({ error: "no rep record linked to this login" }, { status: 400 });
  const db = supabaseAdmin();
  if (body.clearId) {
    await db.from("rep_away").update({ cleared_at: new Date().toISOString() }).eq("id", body.clearId).eq("rep_id", repId);
    return NextResponse.json({ ok: true });
  }
  const ok = (d: unknown) => typeof d === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d);
  if (!ok(body.start)) return NextResponse.json({ error: "start date required" }, { status: 400 });
  if (body.end != null && body.end !== "" && !ok(body.end)) return NextResponse.json({ error: "bad end date" }, { status: 400 });
  if (body.end && body.end < body.start!) return NextResponse.json({ error: "end is before start" }, { status: 400 });
  const { data, error } = await db.from("rep_away").insert({ rep_id: repId, start_date: body.start, end_date: body.end || null, reason: (body.reason ?? "").trim().slice(0, 200) || null, set_by: user.email }).select("id").single();
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ ok: true, id: data.id });
}
