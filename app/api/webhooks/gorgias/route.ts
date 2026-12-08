import { NextResponse, after } from "next/server";
import { timingSafeEqual } from "crypto";
import { supabaseAdmin } from "@/lib/supabase";
import { isAuthorizedCron } from "@/lib/cron";
import { syncTicket, webhookSecret, TicketBusy } from "@/lib/gorgias";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Gorgias HTTP integration target (one integration per trigger, created by
 * /api/admin/gorgias/setup). Gorgias doesn't sign payloads and won't retry
 * on an error response, so: check the bearer we gave it (constant-time),
 * log, answer 200 at once, and sync the ticket after the response. The
 * hourly reconcile catches anything that slips.
 *   body: { event, ticket_id, customer_email }  (our own template)
 */
let cached: { secret: string | null; at: number } | null = null;
async function expectedSecret(db: ReturnType<typeof supabaseAdmin>) {
  if (cached && Date.now() - cached.at < 60_000) return cached.secret;
  const s = await webhookSecret(db).catch(() => null);
  cached = { secret: s, at: Date.now() };
  return s;
}
function bearerOk(header: string | null, secret: string | null) {
  if (!header || !secret) return false;
  const given = header.replace(/^Bearer\s+/i, "").trim();
  const a = Buffer.from(given), b = Buffer.from(secret);
  return a.length === b.length && timingSafeEqual(a, b);
}

export async function POST(req: Request) {
  const db = supabaseAdmin();
  if (!isAuthorizedCron(req) && !bearerOk(req.headers.get("authorization"), await expectedSecret(db))) {
    return NextResponse.json({ ok: false, error: "unauthorized" }, { status: 401 });
  }
  let body: Record<string, unknown> = {};
  try {
    const ct = req.headers.get("content-type") ?? "";
    body = ct.includes("json") ? await req.json() : Object.fromEntries((await req.formData()).entries());
  } catch {}
  const event = String(body.event ?? new URL(req.url).searchParams.get("event") ?? "unknown").slice(0, 60);
  const ticketId = Number(body.ticket_id ?? (body.ticket as any)?.id);
  const { data: log } = await db.from("gorgias_webhook_log").insert({ event, ticket_id: Number.isFinite(ticketId) ? ticketId : null, payload: body }).select("id").single();
  if (!Number.isFinite(ticketId) || ticketId <= 0) return NextResponse.json({ ok: true, ignored: "no ticket id" });

  after(async () => {
    // Gorgias sends 3–4 events per ticket within a second; only one sync runs at a
    // time per ticket. A worker that finds the ticket busy waits and syncs once more
    // so a message that arrived after the first fetch still lands.
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        await syncTicket(db, ticketId);
        if (log) await db.from("gorgias_webhook_log").update({ processed_at: new Date().toISOString(), error: attempt ? `after ${attempt} wait(s)` : null }).eq("id", log.id);
        return;
      } catch (e) {
        if (e instanceof TicketBusy && attempt < 2) { await new Promise((r) => setTimeout(r, 4000)); continue; }
        if (log) await db.from("gorgias_webhook_log").update({ error: (e instanceof Error ? e.message : String(e)).slice(0, 500) }).eq("id", log.id);
        return;
      }
    }
  });
  return NextResponse.json({ ok: true });
}
