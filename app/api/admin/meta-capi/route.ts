import { NextRequest, NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase";
import { getSessionUser } from "@/lib/auth";
import { isAuthorizedCron } from "@/lib/cron";
import { capiConfigured, DATASET_ID, sendBatch, buildUserData } from "@/lib/meta-capi";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Meta CAPI status + test (admin or cron bearer).
 *   GET  → configured?, dataset, counts by event/status (14d), last failure, match-key coverage
 *   POST { test: true, testCode? } → one TestEvent (shows under Events Manager → Test events)
 */
async function allowed(req: Request) {
  if (isAuthorizedCron(req)) return true;
  const u = await getSessionUser();
  return !!u && u.role === "admin";
}

export async function GET(req: NextRequest) {
  if (!(await allowed(req))) return NextResponse.json({ error: "admin only" }, { status: 403 });
  const db = supabaseAdmin();
  const since = new Date(Date.now() - 14 * 86_400_000).toISOString();
  const [{ data: rows }, { data: lastFail }] = await Promise.all([
    db.from("meta_capi_events").select("event_name, status, match_keys, event_time").gte("event_time", since).limit(5000),
    db.from("meta_capi_events").select("event_id, response, event_time").eq("status", "failed").order("event_time", { ascending: false }).limit(1).maybeSingle(),
  ]);
  const counts: Record<string, Record<string, number>> = {};
  const keyCoverage: Record<string, number> = {};
  for (const r of rows ?? []) {
    counts[r.event_name] = counts[r.event_name] ?? {};
    counts[r.event_name][r.status] = (counts[r.event_name][r.status] ?? 0) + 1;
    for (const k of r.match_keys ?? []) keyCoverage[k] = (keyCoverage[k] ?? 0) + 1;
  }
  // Shape of the token WITHOUT revealing it: length, first/last 3 chars, and whether it carries whitespace or quotes (the usual paste faults).
  const tok = process.env.META_CAPI_TOKEN ?? "";
  const tokenShape = tok ? { length: tok.length, head: tok.slice(0, 3), tail: tok.slice(-3), hasWhitespace: /\s/.test(tok), hasQuotes: /["']/.test(tok), nonAscii: /[^\x21-\x7e]/.test(tok) } : null;
  return NextResponse.json({ tokenShape, configured: capiConfigured(), dataset: DATASET_ID(), testCode: !!process.env.META_CAPI_TEST_CODE, counts, keyCoverage, sentTotal: (rows ?? []).filter((r) => r.status === "sent").length, lastFailure: lastFail ?? null });
}

export async function POST(req: NextRequest) {
  if (!(await allowed(req))) return NextResponse.json({ error: "admin only" }, { status: 403 });
  if (!capiConfigured()) return NextResponse.json({ error: "META_CAPI_TOKEN not configured" }, { status: 503 });
  let body: { test?: boolean; testCode?: string } = {};
  try { body = await req.json(); } catch {}
  if (!body.test) return NextResponse.json({ error: "nothing to do" }, { status: 400 });
  const { user_data } = buildUserData({ id: "capi-test", name: "Test Lead", emails: [{ value: "test@lonepeakoverland.com" }], phones: [{ e164: "+15555550100" }] });
  const r = await sendBatch([{ event_name: "LeadContacted", event_time: Math.floor(Date.now() / 1000), event_id: `test:${Date.now()}`, action_source: "website", event_source_url: "https://lonepeakoverland.com", user_data, custom_data: { lead_event_source: "LPO Sales Engine", event_source: "crm", lead_stage: "test" } }], { testCode: body.testCode ?? null });
  return NextResponse.json({ ok: r.ok, status: r.status, body: r.body });
}
