import { NextRequest, NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase";
import { getSessionUser } from "@/lib/auth";
import { computeEngagement, laToday, type RepEngagement } from "@/lib/engagement";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * A rep's private focus numbers (the 80% productive KPI) — today plus a
 * 10-working-day trend. Admin-only while we dial it in: admins pass
 * ?rep=<email> to preview any rep; reps get their own row once
 * rep_activity_config.config.rep_focus_enabled is true (403 until then).
 *   ?date=YYYY-MM-DD (PT day, default today)  ?trend=0 to skip history
 */
const dayCache = new Map<string, { at: number; rows: RepEngagement[] }>();
async function forDay(db: ReturnType<typeof supabaseAdmin>, date: string) {
  const past = date < laToday();
  const hit = dayCache.get(date);
  if (hit && Date.now() - hit.at < (past ? 3_600_000 : 60_000)) return hit.rows;
  const rows = await computeEngagement(db, date);
  if (dayCache.size > 60) dayCache.clear();
  dayCache.set(date, { at: Date.now(), rows });
  return rows;
}
function shiftDay(date: string, n: number) {
  const d = new Date(`${date}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

export async function GET(req: NextRequest) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const db = supabaseAdmin();
  const { data: cfgRow } = await db.from("rep_activity_config").select("config").eq("id", true).maybeSingle();
  const cfg = (cfgRow?.config as any) ?? {};
  const enabled = !!cfg.rep_focus_enabled || !!cfg.kpi?.rep_visible; // the KPI "reps can see" switch covers Focus too
  const target = Number(cfg.productive_pct ?? 80) / 100;
  const callHours = Number(cfg.kpi_hours ?? 4);
  const p = req.nextUrl.searchParams;
  const isAdmin = user.role === "admin";
  const repEmail = isAdmin && p.get("rep") ? String(p.get("rep")).toLowerCase() : enabled || isAdmin ? user.email : null;
  if (!repEmail) return NextResponse.json({ error: "not enabled yet", enabled }, { status: 403 });
  const date = /^\d{4}-\d{2}-\d{2}$/.test(p.get("date") ?? "") ? p.get("date")! : laToday();

  const today = (await forDay(db, date)).find((r) => r.email === repEmail) ?? null;
  const trend: { date: string; pct: number | null; productiveS: number; observedS: number; engagedS: number; idleS: number }[] = [];
  if (p.get("trend") !== "0") {
    for (let i = 13; i >= 1; i--) {
      const d = shiftDay(date, -i);
      const dow = new Date(`${d}T12:00:00Z`).getUTCDay();
      if (dow === 0 || dow === 6) continue;
      const r = (await forDay(db, d)).find((x) => x.email === repEmail);
      if (r && r.observedS > 0) trend.push({ date: d, pct: r.productivePct, productiveS: r.productiveS, observedS: r.observedS, engagedS: r.engagedS, idleS: r.idleS });
    }
  }
  const { data: reps } = isAdmin ? await db.from("reps").select("name, email").eq("active", true).not("email", "is", null).order("name") : { data: null };
  return NextResponse.json({ date, rep: repEmail, enabled, target, callHours, today, trend, reps: reps ?? undefined, previewing: isAdmin && repEmail !== user.email });
}
