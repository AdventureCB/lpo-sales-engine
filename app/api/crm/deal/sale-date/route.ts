import { NextRequest, NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase";
import { getSessionUser } from "@/lib/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Sale-date detection for the Confirm flow: the contact's first paid Shopify
 * order ≥ $5,000 in the last 180 days (the camper/build order, not the $500
 * deposit). GET ?id=<deal id> → { detected: { date, orderName, totalCents } | null }
 */
export async function GET(req: NextRequest) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const id = req.nextUrl.searchParams.get("id");
  if (!id) return NextResponse.json({ error: "id required" }, { status: 400 });
  const db = supabaseAdmin();
  const { data: deal } = await db.from("crm_deals").select("id, contact_id, status, won_at, sold_at, sold_source").eq("id", id).maybeSingle();
  if (!deal) return NextResponse.json({ error: "not found" }, { status: 404 });
  let detected: { date: string; orderName: string | null; totalCents: number } | null = null;
  if (deal.contact_id) {
    const { data } = await db.rpc("shopify_sale_for_contact", { p_contact_id: deal.contact_id, p_before: deal.won_at ?? new Date().toISOString() });
    const s = Array.isArray(data) ? data[0] : null;
    if (s?.created_at) detected = { date: s.created_at, orderName: s.order_name ?? null, totalCents: Number(s.total_cents ?? 0) };
  }
  return NextResponse.json({ detected, soldAt: deal.sold_at, soldSource: deal.sold_source, wonAt: deal.won_at });
}
