import { NextRequest, NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase";
import { scoreboardReps } from "@/lib/scoreboard-reps";
import { buildScoreboard } from "@/lib/scoreboard";
import { envOptional } from "@/lib/env";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const LOOKBACK_DAYS = 40; // covers month + both weeks

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Standard ranges (day/week/lastweek/month) in one response, or a custom
 * range via ?start=YYYY-MM-DD&end=YYYY-MM-DD.
 */
export async function GET(req: NextRequest) {
  const params = new URL(req.url).searchParams;
  const start = params.get("start");
  const end = params.get("end");
  let custom: { start: string; end: string } | undefined;
  if (start || end) {
    if (
      !start || !end || !DATE_RE.test(start) || !DATE_RE.test(end) ||
      start > end ||
      (Date.parse(end) - Date.parse(start)) / 86400_000 > 400
    ) {
      return NextResponse.json({ error: "invalid date range" }, { status: 400 });
    }
    custom = { start, end };
  }

  const db = supabaseAdmin();
  const since = custom
    ? // one extra day so timezone offset can't clip the range's first morning
      new Date(Date.parse(`${custom.start}T00:00:00Z`) - 86400_000).toISOString()
    : new Date(Date.now() - LOOKBACK_DAYS * 86400_000).toISOString();

  // Supabase caps every select at 1000 rows SILENTLY — the 40-day windows
  // crossed that in July 2026 (dial counts visibly wobbled as upserts
  // reshuffled which arbitrary 1000 came back). Always page these.
  async function fetchAllPages<T>(build: (from: number, to: number) => any): Promise<T[]> {
    const out: T[] = [];
    for (let from = 0; ; from += 1000) {
      const { data, error } = await build(from, from + 999);
      if (error) throw new Error(error.message);
      out.push(...(data ?? []));
      if (!data || data.length < 1000) return out;
    }
  }

  let calls: any[], messages: any[];
  const [repsRes, journeysRes] = await Promise.all([
    scoreboardReps(db).then((reps) => ({ data: reps, error: null as any })),
    // Deposits MTD + (legacy) commission: journeys with a deposit this month.
    db
      .from("sales_journeys")
      .select("rep_id, state, confirmed_at, deposit_started_at, commission_amount_cents")
      .or(`confirmed_at.not.is.null,deposit_started_at.gte.${new Date(Date.now() - 45 * 86_400_000).toISOString()}`),
  ]);
  try {
    [calls, messages] = await Promise.all([
      fetchAllPages((from, to) =>
        db
          .from("call_events")
          .select("rep_id, direction, started_at, answered_at, duration_s, classification, disposition")
          .gte("started_at", since)
          .order("started_at")
          .range(from, to)
      ),
      // Texts: sms_messages holds every provider (message_events was the
      // Quo-era metrics table and went quiet when texting moved to Telnyx —
      // the tiles read zero for months, Kyle 12/4).
      fetchAllPages((from, to) =>
        db
          .from("sms_messages")
          .select("rep_id, direction, sent_at")
          .gte("sent_at", since)
          .order("sent_at")
          .range(from, to)
      ),
    ]);
  } catch (e) {
    console.error("scoreboard paged fetch failed", e);
    return NextResponse.json({ error: "db error" }, { status: 500 });
  }

  const firstError = repsRes.error ?? journeysRes.error;
  if (firstError) {
    console.error("scoreboard query failed", firstError);
    return NextResponse.json({ error: "db error" }, { status: 500 });
  }

  // Confirmed deals in the window → the owning rep (owner_pipedrive_id → reps).
  const repIds = (repsRes.data ?? []).map((r: any) => r.id);
  const [{ data: repPd }, { data: wonDeals }] = await Promise.all([
    db.from("reps").select("id, pipedrive_user_id").in("id", repIds),
    // Confirmations land on the SALE date (sold_at, else won_at) — see migration 00206.
    db.from("crm_deals").select("owner_pipedrive_id, won_at, sold_at").eq("status", "won").or(`sold_at.gte.${since},and(sold_at.is.null,won_at.gte.${since})`).limit(5000),
  ]);
  const repByPd = new Map((repPd ?? []).filter((r: any) => r.pipedrive_user_id != null).map((r: any) => [r.pipedrive_user_id, r.id]));
  const wins = (wonDeals ?? [])
    .map((d: any) => ({ rep_id: repByPd.get(d.owner_pipedrive_id) as string | undefined, won_at: (d.sold_at ?? d.won_at) as string }))
    .filter((w) => w.rep_id) as { rep_id: string; won_at: string }[];

  const timeZone = envOptional("APP_TIMEZONE") ?? "America/Los_Angeles";
  return NextResponse.json(
    buildScoreboard(
      repsRes.data ?? [],
      calls as any,
      messages as any,
      journeysRes.data ?? [],
      timeZone,
      new Date(),
      custom,
      wins
    )
  );
}
