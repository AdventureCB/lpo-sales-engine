import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase";
import { getSessionUser } from "@/lib/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const STAGES = ["Cold", "Warm", "Hot"];

/**
 * Funnel health → open deals in Cold / Warm / Hot and how long they've sat
 * there (Kyle 12/28).   GET [?rep=<pipedrive user id>]
 */
export async function GET(req: Request) {
  const user = await getSessionUser();
  if (!user || user.role !== "admin") return NextResponse.json({ error: "admin only" }, { status: 403 });
  const p = new URL(req.url).searchParams;
  const rep = p.get("rep") && /^\d+$/.test(p.get("rep")!) ? Number(p.get("rep")) : null;
  const { data, error } = await supabaseAdmin().rpc("stage_dwell", { p_stage_names: STAGES, p_owner_pd: rep });
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  const byName = new Map(((data ?? []) as any[]).map((r) => [String(r.stage).trim().toLowerCase(), r]));
  // Always return all three, in funnel order, even when a stage is empty for this rep.
  const stages = STAGES.map((name) => {
    const r = byName.get(name.toLowerCase());
    const num = (k: string) => Number(r?.[k] ?? 0);
    return {
      stage: name, stageId: r?.stage_id ?? null, deals: num("deals"), valueCents: num("value_cents"),
      medianDays: r?.median_days == null ? null : Number(r.median_days), oldestDays: r?.oldest_days == null ? null : Number(r.oldest_days),
      buckets: { d0_7: num("d0_7"), d8_14: num("d8_14"), d15_30: num("d15_30"), d31_60: num("d31_60"), d61_90: num("d61_90"), d91_180: num("d91_180"), d180p: num("d180p") },
      touched7d: num("touched_7d"),
    };
  });
  return NextResponse.json({ rep, stages, at: new Date().toISOString() });
}
