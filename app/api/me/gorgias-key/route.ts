import { NextRequest, NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase";
import { getSessionUser } from "@/lib/auth";
import { deleteRepKey, repAuth, setRepKey, whoAmI } from "@/lib/gorgias";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * A rep's own Gorgias API key (Settings → REST API in Gorgias). Stored in
 * Vault, never returned. Replies from the inbox go out under their name.
 *   GET → { connected, agent }   POST { key } → verifies, stores   DELETE → removes
 */
export async function GET() {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const auth = await repAuth(supabaseAdmin(), user.email);
  if (!auth) return NextResponse.json({ connected: false });
  try {
    const me = await whoAmI(auth);
    return NextResponse.json({ connected: true, agent: me });
  } catch {
    return NextResponse.json({ connected: true, agent: null, stale: true });
  }
}

export async function POST(req: NextRequest) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  let body: { key?: string } = {};
  try { body = await req.json(); } catch {}
  const key = (body.key ?? "").trim();
  if (key.length < 20) return NextResponse.json({ error: "paste the whole key" }, { status: 400 });
  // The key belongs to the Gorgias user whose login is this rep's email.
  let me;
  try { me = await whoAmI({ user: user.email, key }); }
  catch (e) { return NextResponse.json({ error: `Gorgias rejected that key for ${user.email}: ${e instanceof Error ? e.message.slice(0, 120) : "error"}` }, { status: 400 }); }
  await setRepKey(supabaseAdmin(), user.email, key);
  return NextResponse.json({ ok: true, connected: true, agent: me });
}

export async function DELETE() {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  await deleteRepKey(supabaseAdmin(), user.email);
  return NextResponse.json({ ok: true, connected: false });
}
