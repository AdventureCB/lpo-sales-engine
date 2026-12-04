import { NextRequest, NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase";
import { getSessionUser } from "@/lib/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Lead handling by source for the Scoreboard. Sales reps are always scoped
 * to their OWN deals (the rep param is ignored); admins may pass ?rep= or
 * see the whole team. Same RPC and definitions as Funnel health.
 */
export async function GET(req: NextRequest) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const p = new URL(req.url).searchParams;
  const start = /^\d{4}-\d{2}-\d{2}$/.test(p.get("start") ?? "") ? p.get("start")! : null;
  const end = /^\d{4}-\d{2}-\d{2}$/.test(p.get("end") ?? "") ? p.get("end")! : null;
  if (!start || !end) return NextResponse.json({ error: "start and end (YYYY-MM-DD) required" }, { status: 400 });
  const from = new Date(`${start}T00:00:00-08:00`).toISOString();
  const to = new Date(new Date(`${end}T00:00:00-08:00`).getTime() + 86_400_000).toISOString();
  let rep: number | null;
  if (user.role === "admin") rep = p.get("rep") && /^\d+$/.test(p.get("rep")!) ? Number(p.get("rep")) : null;
  else {
    if (user.pipedriveUserId == null) return NextResponse.json({ error: "no rep record linked to your login" }, { status: 400 });
    rep = user.pipedriveUserId;
  }
  const status = ["all", "open", "closed"].includes(p.get("status") ?? "") ? p.get("status")! : "all";
  const { data, error } = await supabaseAdmin().rpc("lead_handling_report", { p_from: from, p_to: to, p_owner_pd: rep, p_exclude_hotlist: p.get("exclHotlist") === "1", p_status: status });
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ start, end, rep, ...(data as object) });
}
