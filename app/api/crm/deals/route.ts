import { NextRequest, NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase";
import { getSessionUser } from "@/lib/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const SORTS: Record<string, string> = {
  timezone: "crm_contacts(tz_offset)", // to-one embedded order (PostgREST 12+)
  updated: "updated_at",
  created: "pd_add_time",
  title: "title",
  value: "value_cents",
  activity: "last_activity_at",
  stage_changed: "stage_changed_at",
  ai_confidence: "deal_profiles(overall_confidence)", // to-one reverse embed (PK deal_id)
  dials: "attempt_count", // trigger-maintained call stats (migration 00142)
  conversations: "contact_count",
  first_attempt: "first_attempt_at",
  last_attempt: "last_attempt_at",
};

/** Deal browser over the mirrored CRM (all roles). */
export async function GET(req: NextRequest) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  const p = new URL(req.url).searchParams;
  const page = Math.max(0, Number(p.get("page")) || 0);
  const sort = SORTS[p.get("sort") ?? "updated"] ?? "updated_at";
  const asc = p.get("dir") === "asc";
  const PAGE_SIZE = 50;

  // Filtering by timezone constrains the PARENT list, which needs an inner
  // join on the embedded contact (a plain embed leaves deals unfiltered).
  const tz = p.get("tz"); // west | central | east
  const phoneF = p.get("phone"); // has | none — usable phone on the contact (generated column)
  const contactEmbed = tz || phoneF
    ? "crm_contacts!inner ( name, phones, emails, tz_offset, attribution )"
    : "crm_contacts ( name, phones, emails, tz_offset, attribution )";

  const db = supabaseAdmin();
  let q = db
    .from("crm_deals")
    .select(
      `id, title, status, value_cents, owner_pipedrive_id, contact_id, stage_changed_at, last_activity_at, updated_at, pd_add_time, pipedrive_deal_id, truck_model, interests, attempt_count, contact_count, first_attempt_at, last_attempt_at, first_contact_at, crm_stages ( name, pipeline_id, crm_pipelines ( name ) ), ${contactEmbed}, deal_sources ( name ), deal_profiles ( overall_confidence )`,
      { count: "exact" }
    );

  if (p.get("status")) q = q.eq("status", p.get("status"));
  if (p.get("stageId")) q = q.eq("stage_id", p.get("stageId"));
  const ownerParam = p.get("owner");
  if (ownerParam === "none") q = q.is("owner_pipedrive_id", null);
  else if (ownerParam) q = q.eq("owner_pipedrive_id", Number(ownerParam));
  const source = p.get("source");
  if (source === "none") q = q.is("source_id", null);
  else if (source) q = q.eq("source_id", source);
  // West ≤ −7, Central = −6, East ≥ −5 (offsets are contiguous by region).
  if (tz === "west") q = q.lte("crm_contacts.tz_offset", -7);
  else if (tz === "central") q = q.eq("crm_contacts.tz_offset", -6);
  else if (tz === "east") q = q.gte("crm_contacts.tz_offset", -5);

  // ── Advanced filters ──
  const hasAct = p.get("hasActivity"); // "yes" | "no"
  if (hasAct === "yes") q = q.not("last_activity_at", "is", null);
  else if (hasAct === "no") q = q.is("last_activity_at", null);
  if (p.get("activityAfter")) q = q.gte("last_activity_at", p.get("activityAfter")!);
  if (p.get("activityBefore")) q = q.lte("last_activity_at", p.get("activityBefore")!);
  const make = p.get("make");
  if (make) q = q.ilike("truck_model", `${make.replace(/[%_]/g, "")}%`);
  const interests = (p.get("interests") ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  if (interests.length) q = q.overlaps("interests", interests);
  if (p.get("valueMin")) q = q.gte("value_cents", Math.round(Number(p.get("valueMin")) * 100));
  if (p.get("valueMax")) q = q.lte("value_cents", Math.round(Number(p.get("valueMax")) * 100));
  // Contact state + attempt/contact counts — same definitions as the Ad ROI
  // lead-contact funnel (attempt = outbound dial, contact = real conversation).
  if (phoneF === "none") q = q.eq("crm_contacts.has_usable_phone", false);
  else if (phoneF === "has") q = q.eq("crm_contacts.has_usable_phone", true);
  const contact = p.get("contact"); // contacted | attempted | untouched
  if (contact === "contacted") q = q.gt("contact_count", 0);
  else if (contact === "attempted") q = q.gt("attempt_count", 0).eq("contact_count", 0);
  else if (contact === "untouched") q = q.eq("attempt_count", 0);
  const num = (k: string) => (p.get(k) !== null && p.get(k) !== "" && Number.isFinite(Number(p.get(k))) ? Math.max(0, Math.floor(Number(p.get(k)))) : null);
  const attMin = num("attemptsMin"), attMax = num("attemptsMax"), conMin = num("contactsMin"), conMax = num("contactsMax");
  if (attMin != null) q = q.gte("attempt_count", attMin);
  if (attMax != null) q = q.lte("attempt_count", attMax);
  if (conMin != null) q = q.gte("contact_count", conMin);
  if (conMax != null) q = q.lte("contact_count", conMax);

  // Search matches the trigger-maintained search_blob (migration 00090):
  // title + contact name + emails + phone digits + source name. Words AND
  // together; phone-looking words collapse to digits (last 10, matching
  // contact_phone_set's normalization).
  const search = (p.get("q") ?? "").trim();
  if (search) {
    const words = search
      .split(/\s+/)
      .map((w) => (/^[+\d][\d\s\-().]*$/.test(w) ? w.replace(/\D/g, "").slice(-10) : w.replace(/[%_]/g, "")))
      .filter(Boolean);
    for (const w of words) q = q.ilike("search_blob", `%${w}%`);
  }

  const ordered = q.order(sort, { ascending: asc, nullsFirst: false });
  let { data, count, error } = await ordered.range(page * PAGE_SIZE, page * PAGE_SIZE + PAGE_SIZE - 1);
  // A remembered page past the end of a now-smaller result (filters changed
  // on page 4 → "offset 150 requested, only 7 rows", PGRST103) is not an
  // error — serve page 0 and tell the client where it landed (Jackson 12/15).
  let servedPage = page;
  if (error?.code === "PGRST103" && page > 0) {
    servedPage = 0;
    ({ data, count, error } = await ordered.range(0, PAGE_SIZE - 1));
  }
  if (error) {
    console.error("crm deals query failed", error);
    return NextResponse.json({ error: "db error" }, { status: 500 });
  }

  // ── Enrich the page: next activity, call stats, buy signal ──
  const deals = (data ?? []) as any[];
  const dealIds = deals.map((d) => d.id);
  const contactIds = [...new Set(deals.map((d) => d.contact_id).filter(Boolean))];
  const emails = [
    ...new Set(
      deals.flatMap((d) => ((d.crm_contacts?.emails as any[]) ?? []).map((e) => (e.value ?? "").toLowerCase()).filter(Boolean))
    ),
  ];

  if (dealIds.length > 0) {
    const nowIso = new Date().toISOString();
    const sevenAgo = new Date(Date.now() - 7 * 86_400_000).toISOString();
    const [{ data: nextActs }, { data: signals }] = await Promise.all([
      // Soonest pending (undone) scheduled activity per deal/contact.
      db
        .from("crm_activities")
        .select("deal_id, contact_id, due_at")
        .not("due_at", "is", null)
        .is("done_at", null)
        .or(`deal_id.in.(${dealIds.join(",")})${contactIds.length ? `,contact_id.in.(${contactIds.join(",")})` : ""}`)
        .order("due_at"),
      // Buy signal reads engagement_events (broad — the hot-list cron sweeps
      // it), NOT klaviyo_events (only synced on page-view, ~16 contacts).
      // Buy-intent types are Shopify-sourced: checkout_started, builder_save.
      emails.length
        ? db
            .from("engagement_events")
            .select("person_email, type, occurred_at")
            .in("person_email", emails)
            .gte("occurred_at", sevenAgo)
            .filter("type", "imatch", "(cart|checkout|builder_save|save.?build|abandon|3d)")
            .order("occurred_at", { ascending: false })
        : Promise.resolve({ data: [] as any[] }),
    ]);

    // next activity: earliest due per deal (deal-linked wins, else contact-linked)
    const nextByDeal = new Map<string, string>();
    const nextByContact = new Map<string, string>();
    for (const a of nextActs ?? []) {
      if (a.deal_id && !nextByDeal.has(a.deal_id)) nextByDeal.set(a.deal_id, a.due_at);
      if (a.contact_id && !nextByContact.has(a.contact_id)) nextByContact.set(a.contact_id, a.due_at);
    }
    const prettyMetric = (t: string) =>
      ({ checkout_started: "Checkout started", builder_save: "Saved build", added_to_cart: "Added to cart" } as Record<string, string>)[t] ??
      t.replace(/_/g, " ").replace(/^\w/, (c) => c.toUpperCase());
    const signalByEmail = new Map<string, { metric: string; at: string }>();
    for (const s of signals ?? []) {
      const key = (s.person_email ?? "").toLowerCase();
      if (!signalByEmail.has(key)) signalByEmail.set(key, { metric: prettyMetric(s.type), at: s.occurred_at });
    }

    // Ad source + estimated lead cost (channel CPL, cached 10 min).
    let cpl: Map<string, number | null> | null = null;
    try {
      const { cachedLeadCost } = await import("@/lib/lead-cost");
      const report = await cachedLeadCost(db, 30);
      cpl = new Map(report.channels.map((c) => [c.channel, c.cplCents]));
    } catch {}
    const { contactAdInfo } = await import("@/lib/lead-cost");

    for (const d of deals) {
      d.next_activity_at = nextByDeal.get(d.id) ?? (d.contact_id ? nextByContact.get(d.contact_id) : null) ?? null;
      // Dials / convos come straight from the maintained columns, so the
      // numbers in the row are exactly what the filters and sorts use.
      d.dials = Number(d.attempt_count ?? 0);
      d.conversations = Number(d.contact_count ?? 0);
      const em = ((d.crm_contacts?.emails as any[]) ?? []).map((e) => (e.value ?? "").toLowerCase());
      d.buy_signal = em.map((e: string) => signalByEmail.get(e)).find(Boolean) ?? null;
      const ad = contactAdInfo(d.crm_contacts?.attribution);
      d.ad_source = ad.source;
      d.ad_channel = ad.channel;
      d.lead_cost_cents = ad.channel && cpl ? cpl.get(ad.channel) ?? null : null;
    }
  }

  return NextResponse.json({ deals, total: count ?? 0, page: servedPage, pageSize: PAGE_SIZE });
}
