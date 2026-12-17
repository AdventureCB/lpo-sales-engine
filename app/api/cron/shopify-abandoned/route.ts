import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase";
import { isAuthorizedCron } from "@/lib/cron";
import { envOptional } from "@/lib/env";
import { shopifyAdminConfigured, shopifyAdminToken } from "@/lib/shopify-admin";
import { processIntake, type IntakeSource } from "@/lib/intake";
import { getProfileByEmail } from "@/lib/klaviyo";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

const SHOP = "lone-peak-overland.myshopify.com";

/**
 * Abandoned-checkout poller (the native "New Abandoned Cart" Zapier trigger —
 * Shopify has no webhook for abandonment, so Zapier polls too). Every 15 min:
 * pull recent abandoned checkouts, apply each enabled engine's SKU filter and
 * settle-delay, and hand matches to the Intake Engine. Idempotent by
 * checkout id, so re-polling the same window is free.
 */
export async function GET(req: Request) {
  if (!isAuthorizedCron(req)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const db = supabaseAdmin();
  // ?days=N widens the scan window for one-off backfills (idempotent by
  // checkout id, so re-sweeping is safe). Normal cadence stays at 7.
  const windowDays = Math.min(Math.max(Number(new URL(req.url).searchParams.get("days")) || 7, 1), 60);

  const { data: sources } = await db
    .from("intake_sources")
    .select("id, channel_id, label, adapter, enabled, config")
    .eq("adapter", "shopify_abandoned_checkout")
    .eq("enabled", true);

  if (!shopifyAdminConfigured()) {
    return NextResponse.json({ error: "Shopify admin credentials not configured (SHOPIFY_CLIENT_ID/SECRET or legacy SHOPIFY_ADMIN_TOKEN)" }, { status: 200 });
  }
  const token = await shopifyAdminToken(db);
  const version = envOptional("SHOPIFY_API_VERSION") ?? "2026-01";
  const createdMin = new Date(Date.now() - windowDays * 86_400_000).toISOString();
  const r = await fetch(
    `https://${SHOP}/admin/api/${version}/checkouts.json?limit=250&created_at_min=${encodeURIComponent(createdMin)}`,
    { headers: { "X-Shopify-Access-Token": token } }
  );
  if (!r.ok) {
    const text = await r.text();
    return NextResponse.json({ error: `shopify ${r.status}: ${text.slice(0, 200)}` }, { status: 502 });
  }
  const { checkouts } = await r.json();

  // Identity bridge (Kyle 12/17, Noel Baluyot): a shopper who types their
  // email only on the checkout page is invisible to attr.js (it runs on the
  // storefront, not in checkout), so Klaviyo reported "checkout started" while
  // the deal page's website activity stopped at their last identified visit.
  // The cart attributes the beacon stamps (attr_vid + touches) ride into the
  // checkout's note_attributes — link the browser to the email here, exactly
  // as the order webhook does at purchase, so the visits show up within 15 min.
  let linked = 0;
  {
    const { touchesFromFlat, mergeContactAttribution, linkVisitor, mergeFromVisitorLink } = await import("@/lib/attribution");
    for (const co of checkouts ?? []) {
      const email = co.email ?? co.customer?.email ?? null;
      if (!email) continue;
      const flat: Record<string, unknown> = {};
      for (const na of co.note_attributes ?? []) if (na?.name && typeof na.value === "string") flat[na.name] = na.value;
      if (typeof flat.attr_vid !== "string") continue;
      const { data: already } = await db.from("web_visitor_links").select("email").eq("visitor_id", flat.attr_vid).maybeSingle();
      if (already?.email === String(email).trim().toLowerCase()) continue;
      if (await linkVisitor(db, flat, email)) {
        linked++;
        await mergeContactAttribution(db, email, touchesFromFlat(flat)).catch(() => {});
        await mergeFromVisitorLink(db, email).catch(() => {});
      }
    }
  }
  if (!sources || sources.length === 0) return NextResponse.json({ ok: true, enabled: 0, checkouts: (checkouts ?? []).length, linked });

  const now = Date.now();
  const results: Record<string, number> = {};
  for (const src of sources as IntakeSource[]) {
    const cfg = src.config ?? {};
    const skuNeedle = (cfg.sku_contains ?? "").toLowerCase();
    const minTotalCents = Number(cfg.min_total_cents ?? 0);
    const delayMs = (cfg.delay_minutes ?? 60) * 60_000;

    for (const co of checkouts ?? []) {
      if (co.completed_at) continue; // recovered — not abandoned
      const updated = Date.parse(co.updated_at ?? co.created_at ?? "");
      if (!Number.isFinite(updated) || now - updated < delayMs) continue; // still settling
      // Qualify on EITHER filter: the SKU needle (deposit carts) OR a big
      // cart by dollar total — a $5k+ camper build without the deposit line
      // is just as hot (Kyle, 8/21). No filters configured = take all.
      if (skuNeedle || minTotalCents > 0) {
        const skuHit = skuNeedle && (co.line_items ?? []).some((li: any) => (li.sku ?? "").toLowerCase().includes(skuNeedle));
        const totalCents = co.total_price != null ? Math.round(Number(co.total_price) * 100) : 0;
        const bigCart = minTotalCents > 0 && totalCents >= minTotalCents;
        if (!skuHit && !bigCart) continue;
      }
      const email = co.email ?? co.customer?.email ?? null;
      let phone = co.phone ?? co.shipping_address?.phone ?? co.billing_address?.phone ?? co.customer?.phone ?? null;
      if (!email && !phone) continue;
      let name =
        [co.customer?.first_name, co.customer?.last_name].filter(Boolean).join(" ") ||
        co.shipping_address?.name || co.billing_address?.name || null;
      // Klaviyo enrichment for whatever Shopify didn't have — early-bail
      // checkouts can be email-only; the subscriber profile often knows the
      // rest. Only fetched when something is actually missing.
      if (email && (!name || !phone)) {
        const profile = await getProfileByEmail(email).catch(() => null);
        name = name || [profile?.firstName, profile?.lastName].filter(Boolean).join(" ") || null;
        phone = phone || profile?.phoneNumber || null;
      }

      const res = await processIntake(db, src, {
        externalId: String(co.id),
        email,
        phone,
        name,
        valueCents: co.total_price != null ? Math.round(Number(co.total_price) * 100) : null,
        link: co.abandoned_checkout_url ?? null,
        occurredAt: co.updated_at ?? co.created_at ?? null,
        meta: { checkout_token: co.token, source_channel_id: src.channel_id },
      });
      results[res.action] = (results[res.action] ?? 0) + 1;
    }
  }
  return NextResponse.json({ ok: true, engines: sources.length, checkouts: (checkouts ?? []).length, linked, results });
}
