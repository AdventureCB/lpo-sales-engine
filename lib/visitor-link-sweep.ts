import type { SupabaseClient } from "@supabase/supabase-js";
import { getProfileByEmail } from "./klaviyo";
import { linkVisitor, mergeContactAttribution, touchesFromFlat } from "./attribution";

/**
 * Late identity bridge for off-site conversions (Synchrony applications,
 * Kyle 12/18): the lead joins the Klaviyo list — and becomes a deal — before
 * attr.js has pushed `attr_vid` onto their Klaviyo profile, so the intake
 * can't tie their browser (and its Meta click) to the contact. The link then
 * waited for a Klaviyo email click or a rep opening the deal, hours later.
 *
 * Every 15 min: recent deals whose contact has NO visitor link → one profile
 * lookup each (cached in klaviyo_profiles so a contact costs at most one call
 * per 6h) → link + merge attribution when the vid has arrived.
 */
export async function sweepVisitorLinks(db: SupabaseClient, opts: { limit?: number; days?: number } = {}) {
  const limit = opts.limit ?? 25;
  const since = new Date(Date.now() - (opts.days ?? 3) * 86_400_000).toISOString();
  const out = { candidates: 0, lookups: 0, linked: 0, no_vid: 0, no_profile: 0, errors: 0 };

  const { data: deals } = await db
    .from("crm_deals")
    .select("id, created_at, crm_contacts ( id, emails )")
    .gte("created_at", since)
    .order("created_at", { ascending: false })
    .limit(400);
  const byEmail = new Map<string, string>(); // email → contact id (first seen = newest deal)
  for (const d of (deals ?? []) as any[]) {
    const email = String(((d.crm_contacts?.emails as any[]) ?? []).find((e) => e?.value)?.value ?? "").toLowerCase();
    if (email && !byEmail.has(email)) byEmail.set(email, d.crm_contacts.id);
  }
  const emails = [...byEmail.keys()];
  if (!emails.length) return out;

  // Already linked, or checked recently → skip.
  const linked = new Set<string>();
  const fresh = new Set<string>();
  const cutoff = new Date(Date.now() - 6 * 3600_000).toISOString();
  for (let i = 0; i < emails.length; i += 200) {
    const slice = emails.slice(i, i + 200);
    const [{ data: l }, { data: p }] = await Promise.all([
      db.from("web_visitor_links").select("email").in("email", slice),
      db.from("klaviyo_profiles").select("email").in("email", slice).gt("updated_at", cutoff),
    ]);
    for (const r of l ?? []) linked.add(String(r.email).toLowerCase());
    for (const r of p ?? []) fresh.add(String(r.email).toLowerCase());
  }
  const todo = emails.filter((e) => !linked.has(e) && !fresh.has(e));
  out.candidates = todo.length;

  const now = new Date().toISOString();
  for (const email of todo.slice(0, limit)) {
    out.lookups++;
    let profile;
    try {
      profile = await getProfileByEmail(email);
    } catch {
      out.errors++;
      continue; // Klaviyo hiccup: leave the cache alone so we retry next pass
    }
    await db.from("klaviyo_profiles").upsert({ email, profile_id: profile?.id ?? "none", updated_at: now }, { onConflict: "email" });
    if (!profile) { out.no_profile++; continue; }
    const props = profile.properties ?? {};
    if (typeof props.attr_vid !== "string") { out.no_vid++; continue; }
    await mergeContactAttribution(db, email, touchesFromFlat(props)).catch(() => {});
    if (await linkVisitor(db, props, email)) out.linked++;
  }
  return out;
}
