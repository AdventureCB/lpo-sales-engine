import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase";
import { getSessionUser } from "@/lib/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Funnel health → call attempts per lead, by source (cohort = lead source).
 *   GET ?start=YYYY-MM-DD&end=YYYY-MM-DD[&rep=<pipedrive user id>][&exclHotlist=1][&requirePhone=1][&exclReplied=1]
 * Dates are Pacific calendar days; end is inclusive.
 */
export async function GET(req: Request) {
  const user = await getSessionUser();
  if (!user || user.role !== "admin") return NextResponse.json({ error: "admin only" }, { status: 403 });
  const p = new URL(req.url).searchParams;
  const start = p.get("start"), end = p.get("end");
  if (!start || !end || !/^\d{4}-\d{2}-\d{2}$/.test(start) || !/^\d{4}-\d{2}-\d{2}$/.test(end)) return NextResponse.json({ error: "start and end (YYYY-MM-DD) required" }, { status: 400 });
  const pt = (d: string, plusDays = 0) => { const x = new Date(`${d}T12:00:00Z`); x.setUTCDate(x.getUTCDate() + plusDays); const day = x.toISOString().slice(0, 10); const off = new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", timeZoneName: "shortOffset" }).formatToParts(new Date(`${day}T12:00:00Z`)).find((q) => q.type === "timeZoneName")?.value ?? "GMT-8"; const h = Number(off.replace("GMT", "")) || -8; return new Date(Date.parse(`${day}T00:00:00Z`) - h * 3_600_000).toISOString(); };
  const rep = p.get("rep") && /^\d+$/.test(p.get("rep")!) ? Number(p.get("rep")) : null;
  const { data, error } = await supabaseAdmin().rpc("call_attempts_by_source", {
    p_from: pt(start), p_to: pt(end, 1), p_owner_pd: rep, p_exclude_hotlist: p.get("exclHotlist") === "1",
    p_require_phone: p.get("requirePhone") === "1", // only leads we could actually dial
    p_exclude_replied: p.get("exclReplied") === "1", // drop leads who texted/emailed back
  });
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  const rows = ((data ?? []) as any[]).map((r) => ({ source: r.source, leads: Number(r.leads), calls: Number(r.calls), avgCalls: Number(r.avg_calls), medianCalls: Number(r.median_calls), n0: Number(r.n0), n1: Number(r.n1), n2: Number(r.n2), n34: Number(r.n3_4), n5p: Number(r.n5p), connected: Number(r.connected) }));
  const tot = rows.reduce((a, r) => ({ leads: a.leads + r.leads, calls: a.calls + r.calls, n0: a.n0 + r.n0, n1: a.n1 + r.n1, n2: a.n2 + r.n2, n34: a.n34 + r.n34, n5p: a.n5p + r.n5p, connected: a.connected + r.connected }), { leads: 0, calls: 0, n0: 0, n1: 0, n2: 0, n34: 0, n5p: 0, connected: 0 });
  return NextResponse.json({ start, end, rep, sources: rows, totals: { ...tot, avgCalls: tot.leads ? Math.round((tot.calls / tot.leads) * 100) / 100 : 0 } });
}
