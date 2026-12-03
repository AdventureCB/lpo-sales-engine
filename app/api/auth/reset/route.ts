import { NextRequest, NextResponse } from "next/server";
import crypto from "crypto";
import { supabaseAdmin } from "@/lib/supabase";
import { sendGmail } from "@/lib/gmail";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const APP = "https://lpo-sales-engine.vercel.app";
const TTL_MIN = 30;
const MAX_PER_HOUR = 3;
// The company mailbox the reset link is sent from: the first connected admin
// Gmail (cainen@), so it comes from a real colleague, not a no-reply.
const SENDER_ORDER = ["cainen@lonepeakoverland.com", "kyle@lonepeakoverland.com"];

const hash = (t: string) => crypto.createHash("sha256").update(t).digest("hex");

/**
 * Self-serve password reset (public).
 *   POST { email }            → emails a one-time link; always 200 (no account enumeration)
 *   POST { token, password }  → sets the password if the link is valid, unused and < 30 min old
 */
export async function POST(req: NextRequest) {
  let body: { email?: string; token?: string; password?: string } = {};
  try { body = await req.json(); } catch {}
  const db = supabaseAdmin();

  if (typeof body.token === "string" && typeof body.password === "string") {
    if (body.password.length < 8) return NextResponse.json({ error: "Use at least 8 characters." }, { status: 400 });
    const { data: row } = await db.from("password_resets").select("id, user_id, expires_at, used_at").eq("token_hash", hash(body.token)).maybeSingle();
    if (!row || row.used_at || Date.parse(row.expires_at) < Date.now()) return NextResponse.json({ error: "That link has expired or was already used — request a new one." }, { status: 400 });
    const { error } = await db.auth.admin.updateUserById(row.user_id, { password: body.password });
    if (error) return NextResponse.json({ error: "Couldn't set the password — try again." }, { status: 500 });
    await db.from("password_resets").update({ used_at: new Date().toISOString() }).eq("id", row.id);
    return NextResponse.json({ ok: true });
  }

  const email = String(body.email ?? "").trim().toLowerCase();
  if (!email) return NextResponse.json({ ok: true });
  // Always answer ok from here on — the response must not reveal whether an account exists.
  try {
    const { data: au } = await db.from("app_users").select("id, email").eq("email", email).maybeSingle();
    if (!au) return NextResponse.json({ ok: true });
    const since = new Date(Date.now() - 3_600_000).toISOString();
    const { count } = await db.from("password_resets").select("id", { count: "exact", head: true }).eq("email", email).gte("created_at", since);
    if ((count ?? 0) >= MAX_PER_HOUR) return NextResponse.json({ ok: true });

    const token = crypto.randomBytes(32).toString("base64url");
    const ip = (req.headers.get("x-forwarded-for") ?? "").split(",")[0].trim() || null;
    await db.from("password_resets").insert({ user_id: au.id, email, token_hash: hash(token), expires_at: new Date(Date.now() + TTL_MIN * 60_000).toISOString(), requested_ip: ip });

    const { data: accts } = await db.from("gmail_accounts").select("*").in("user_email", SENDER_ORDER).eq("status", "active");
    const account = SENDER_ORDER.map((e) => (accts ?? []).find((a: any) => a.user_email === e)).find(Boolean);
    if (!account) { console.error("password reset: no sender mailbox connected"); return NextResponse.json({ ok: true }); }
    const link = `${APP}/login/reset?token=${token}`;
    await sendGmail(db, account, {
      to: email,
      subject: "Reset your LPO Sales Engine password",
      body: `Someone (hopefully you) asked to reset the password for ${email} on the LPO Sales Engine.\n\nSet a new one here (works once, expires in ${TTL_MIN} minutes):\n${link}\n\nIf you didn't ask for this, ignore this email — your password stays the same.`,
    });
  } catch (e) {
    console.error("password reset request failed", e);
  }
  return NextResponse.json({ ok: true });
}
