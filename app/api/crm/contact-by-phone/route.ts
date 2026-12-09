import { NextRequest, NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase";
import { getSessionUser } from "@/lib/auth";
import { normalizePhone } from "@/lib/identity";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Caller-ID lookup: phone → CRM contact + their most relevant deal. */
export async function GET(req: NextRequest) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const phone = normalizePhone(new URL(req.url).searchParams.get("phone"));
  if (!phone) return NextResponse.json({ contact: null });

  const db = supabaseAdmin();
  const [{ data: contactRow }, { data: ownerRows }] = await Promise.all([
    db.from("crm_contacts").select("id, name").contains("phones", JSON.stringify([{ e164: phone }])).limit(1).maybeSingle(),
    db.rpc("owner_by_phone", { p_phone: phone }),
  ]);
  const owner = Array.isArray(ownerRows) ? ownerRows[0] : null;
  const ver = owner?.version ? ` · ${owner.version === "both" ? "V1+V2" : String(owner.version).toUpperCase()} owner` : "";
  // Camper owner (Demo Finder data) with no CRM contact carrying this number: still a name on the pop.
  const contact = contactRow ?? (owner ? { id: owner.contact_id ?? null, name: owner.name ?? null } : null);
  if (!contact) return NextResponse.json({ contact: null });
  if (!contact.id) return NextResponse.json({ contact: { id: null, name: `${contact.name ?? "Camper owner"}${ver}` }, deal: null, owner: { version: owner?.version ?? null } });

  const { data: deal } = await db
    .from("crm_deals")
    .select("id, title, status, pipedrive_deal_id")
    .eq("contact_id", contact.id)
    .order("status", { ascending: true }) // "open" sorts before "won"/"lost"
    .order("updated_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  return NextResponse.json({
    contact: { id: contact.id, name: `${contact.name ?? ""}${ver}`.trim() || contact.name },
    owner: owner ? { version: owner.version, order: owner.camper_order_name } : null,
    deal: deal
      ? { crmDealId: deal.id, title: deal.title, pipedriveDealId: deal.pipedrive_deal_id }
      : null,
  });
}
