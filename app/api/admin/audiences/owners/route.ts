import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase";
import { getSessionUser } from "@/lib/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Meta customer-list CSV of camper owners (Demo Finder data) — the lookalike
 * seed. Columns follow Meta's customer file template so the uploader maps
 * them automatically: email, phone, fn, ln, zip, ct, st, country.
 * Admin session only. GET /api/admin/audiences/owners?all=1 to include
 * owners without an email (phone-only rows still match).
 */
export async function GET(req: Request) {
  const user = await getSessionUser();
  if (!user || user.role !== "admin") return NextResponse.json({ error: "admin only" }, { status: 403 });
  const all = new URL(req.url).searchParams.get("all") === "1";
  const db = supabaseAdmin();
  const rows: any[] = [];
  for (let from = 0; from < 20_000; from += 1000) {
    const { data } = await db.from("camper_owners").select("name, email, phone, city, state, zip, version, camper_order_at").order("camper_order_at", { ascending: false }).range(from, from + 999);
    rows.push(...(data ?? []));
    if (!data || data.length < 1000) break;
  }
  const esc = (v: unknown) => { const s = v == null ? "" : String(v).trim(); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const seen = new Set<string>();
  const lines = ["email,phone,fn,ln,zip,ct,st,country"];
  for (const r of rows) {
    const email = (r.email ?? "").toLowerCase().trim();
    const phone = (r.phone ?? "").replace(/[^\d+]/g, "");
    if (!email && (!all || !phone)) continue;
    const key = email || phone;
    if (seen.has(key)) continue;
    seen.add(key);
    const [fn, ...rest] = String(r.name ?? "").trim().split(/\s+/);
    lines.push([email, phone, fn ?? "", rest.join(" "), String(r.zip ?? "").replace(/\D/g, "").slice(0, 5), r.city ?? "", r.state ?? "", "US"].map(esc).join(","));
  }
  const today = new Date().toISOString().slice(0, 10);
  return new NextResponse(lines.join("\n"), { headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="lpo-camper-owners-meta-${today}.csv"`, "Cache-Control": "no-store" } });
}
