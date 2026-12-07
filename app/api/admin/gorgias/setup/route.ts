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
    // ?probe=N → compare Gorgias' N most recently updated tickets with the mirror (status / message count / last message) to find drift.
    const msgProbe = new URL(req.url).searchParams.get("messages");
    if (msgProbe) {
      const page: any = await gorgiasFetch<any>(`/tickets/${Number(msgProbe)}/messages?limit=100`);
      return NextResponse.json({ count: (page.data ?? []).length, keys: Object.keys(page), meta: page.meta ?? null, firstKeys: Object.keys(page.data?.[0] ?? {}) });
    }
    const probeN = Number(new URL(req.url).searchParams.get("probe") ?? 0);
    if (probeN > 0) {
      const live: any[] = [];
      let cursor: string | null = null;
      while (live.length < probeN) {
        const page: any = await gorgiasFetch<any>(`/tickets?limit=${Math.min(100, probeN - live.length)}&order_by=updated_datetime:desc${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`);
        live.push(...(page.data ?? []));
        cursor = page.meta?.next_cursor ?? null;
        if (!cursor || !(page.data ?? []).length) break;
      }
      const { data: mine } = await db.from("gorgias_tickets").select("id, status, messages_count, last_message_at, updated_at, assignee_email").in("id", live.map((t) => t.id));
      const byId = new Map((mine ?? []).map((m) => [Number(m.id), m]));
      const drift = live.map((t) => {
        const m = byId.get(Number(t.id));
        const diff: string[] = [];
        if (!m) diff.push("missing");
        else {
          if (m.status !== t.status) diff.push(`status ${m.status}→${t.status}`);
          if (m.messages_count !== t.messages_count) diff.push(`msgs ${m.messages_count}→${t.messages_count}`);
          if ((m.assignee_email ?? null) !== (t.assignee_user?.email ?? null)) diff.push(`assignee ${m.assignee_email ?? "-"}→${t.assignee_user?.email ?? "-"}`);
          if (Math.abs(Date.parse(m.updated_at ?? "") - Date.parse(t.updated_datetime)) > 1000) diff.push(`updated ${m.updated_at}→${t.updated_datetime}`);
        }
        return diff.length ? { id: t.id, subject: String(t.subject ?? "").slice(0, 50), diff } : null;
      }).filter(Boolean);
      const liveOpen = live.filter((t) => t.status === "open").length;
      return NextResponse.json({ probed: live.length, liveOpenInSample: liveOpen, drift });
    }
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
