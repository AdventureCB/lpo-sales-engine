import { NextRequest, NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase";
import { getSessionUser } from "@/lib/auth";
import { isAuthorizedCron } from "@/lib/cron";
import { nextIntakeOwner, type IntakeSource } from "@/lib/intake";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Offboard a rep's book (Kyle 12/15, Parker): every OPEN deal they own goes
 * to the active rotation (the Demo Request engine's pool/weights), their open
 * tasks on those deals move to the new owner, and their active campaign
 * enrollments exit. Won/lost history stays under them.
 *   POST { pipedriveUserId, reason?, dry? }
 */
export async function POST(req: NextRequest) {
  if (!isAuthorizedCron(req)) { const u = await getSessionUser(); if (!u || u.role !== "admin") return NextResponse.json({ error: "admin only" }, { status: 403 }); }
  let body: { pipedriveUserId?: number; reason?: string; dry?: boolean } = {};
  try { body = await req.json(); } catch {}
  const fromPd = Number(body.pipedriveUserId);
  if (!Number.isFinite(fromPd)) return NextResponse.json({ error: "pipedriveUserId required" }, { status: 400 });
  const db = supabaseAdmin();
  const { data: from } = await db.from("reps").select("id, name, email").eq("pipedrive_user_id", fromPd).maybeSingle();
  if (!from) return NextResponse.json({ error: "no such rep" }, { status: 404 });
  const reason = body.reason ?? `${from.name} is no longer with the company`;
  const { data: source } = await db.from("intake_sources").select("*").eq("adapter", "web_form").eq("label", "Demo Request").maybeSingle();
  if (!source) return NextResponse.json({ error: "Demo Request engine not found (used for the rotation)" }, { status: 500 });
  const { data: deals } = await db.from("crm_deals").select("id, title, contact_id").eq("status", "open").eq("owner_pipedrive_id", fromPd).limit(2000);
  const results: any[] = [];
  for (const d of deals ?? []) {
    const owner = await nextIntakeOwner(db, source as IntakeSource);
    if (owner == null) { results.push({ deal: d.title, skipped: "no rep available" }); continue; }
    const { data: rep } = await db.from("reps").select("name, email").eq("pipedrive_user_id", owner).maybeSingle();
    results.push({ deal: d.title, to: rep?.name ?? owner });
    if (body.dry) continue;
    await db.from("crm_deals").update({ owner_pipedrive_id: owner, owner_email: rep?.email ?? null, updated_at: new Date().toISOString() }).eq("id", d.id);
    await db.from("crm_activities").insert({ deal_id: d.id, contact_id: d.contact_id, type: "system", subject: `🔀 Reassigned from ${from.name} to ${rep?.name ?? "a rep"}`, body: reason, actor: "intake", occurred_at: new Date().toISOString() });
    if (rep?.email && from.email) await db.from("crm_activities").update({ actor: rep.email }).eq("deal_id", d.id).eq("actor", from.email).not("due_at", "is", null).is("done_at", null);
  }
  let enrollments = 0;
  if (!body.dry && from.email) {
    const { data: ex } = await db.from("campaign_enrollments").update({ status: "exited", exited_at: new Date().toISOString(), exit_reason: `owner offboarded: ${reason}` }).eq("owner_email", from.email).eq("status", "active").select("id");
    enrollments = ex?.length ?? 0;
  }
  return NextResponse.json({ dry: !!body.dry, from: from.name, deals: results.length, results, enrollmentsExited: enrollments });
}
