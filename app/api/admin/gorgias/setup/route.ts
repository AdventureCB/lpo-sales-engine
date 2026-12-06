import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase";
import { getSessionUser } from "@/lib/auth";
import { isAuthorizedCron } from "@/lib/cron";
import { gorgiasConfigured, setupIntegrations, whoAmI, adminAuth, gorgiasFetch } from "@/lib/gorgias";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * One-time (re-runnable) setup, admin session or cron secret:
 *   GET  → status: key works? which user, mailboxes seen, integrations, counts
 *   POST → create/refresh the three HTTP integrations + record mailboxes
 */
async function allowed(req: Request) {
  if (isAuthorizedCron(req)) return true;
  const u = await getSessionUser();
  return !!u && u.role === "admin";
}

export async function GET(req: Request) {
  if (!(await allowed(req))) return NextResponse.json({ error: "admin only" }, { status: 403 });
  if (!gorgiasConfigured()) return NextResponse.json({ configured: false, hint: "Add GORGIAS_API_USER (the login email the key belongs to) and GORGIAS_API_KEY in Vercel, then redeploy." });
  const db = supabaseAdmin();
  try {
    const me = await whoAmI(adminAuth());
    const [{ data: s }, { count: tickets }, { count: hooks }] = await Promise.all([
      db.from("gorgias_settings").select("*").eq("id", true).maybeSingle(),
      db.from("gorgias_tickets").select("id", { count: "exact", head: true }),
      db.from("gorgias_webhook_log").select("id", { count: "exact", head: true }).gte("received_at", new Date(Date.now() - 86_400_000).toISOString()),
    ]);
    const probe = await gorgiasFetch<any>("/tickets?limit=1&order_by=updated_datetime:desc");
    return NextResponse.json({ configured: true, me, settings: s, mirroredTickets: tickets ?? 0, webhooks24h: hooks ?? 0, latestTicket: probe?.data?.[0] ? { id: probe.data[0].id, subject: probe.data[0].subject, updated: probe.data[0].updated_datetime } : null });
  } catch (e) {
    return NextResponse.json({ configured: true, error: e instanceof Error ? e.message : String(e) }, { status: 502 });
  }
}

export async function POST(req: Request) {
  if (!(await allowed(req))) return NextResponse.json({ error: "admin only" }, { status: 403 });
  if (!gorgiasConfigured()) return NextResponse.json({ error: "Gorgias not configured" }, { status: 503 });
  try {
    const r = await setupIntegrations(supabaseAdmin(), new URL(req.url).origin.replace(/^http:/, "https:"));
    return NextResponse.json({ ok: true, ...r });
  } catch (e) {
    return NextResponse.json({ ok: false, error: e instanceof Error ? e.message : String(e) }, { status: 502 });
  }
}
