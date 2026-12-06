import { NextRequest, NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase";
import { getSessionUser } from "@/lib/auth";
import { callClaudeTool, logAiUsage } from "@/lib/ai";
import { loadDealContext } from "@/lib/ai-scripts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Texts workspace assistant: given a conversation (and its deal when known),
 * return a one-line summary of where things stand, what the customer's last
 * message is really about, and three short replies in the rep's voice.
 *   POST { phone, dealId? }
 * Haiku, every call logged to ai_usage. Nothing is sent — the rep picks.
 */
export async function POST(req: NextRequest) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  let body: { phone?: string; dealId?: string | null } = {};
  try { body = await req.json(); } catch {}
  if (!body.phone) return NextResponse.json({ error: "phone required" }, { status: 400 });
  const db = supabaseAdmin();

  const { data: msgs } = await db.from("sms_messages").select("direction, body, sent_at").eq("peer_phone", body.phone).order("sent_at", { ascending: false }).limit(30);
  const thread = (msgs ?? []).reverse().filter((m) => m.body?.trim());
  if (!thread.length) return NextResponse.json({ summary: null, intent: null, replies: [] });
  const lastIn = [...thread].reverse().find((m) => m.direction === "incoming");

  const ctx = body.dealId ? await loadDealContext(db, body.dealId).catch(() => null) : null;
  const { data: rules } = await db.from("draft_style_rules").select("rule").eq("enabled", true).in("channel", ["all", "sms"]).order("created_at", { ascending: false }).limit(10);
  const repFirst = (user.repName ?? user.email).split(/[\s@]/)[0];

  const systemCached = [
    "You help a Lone Peak Overland sales rep text with a truck-camper buyer. You write like a real person texting from their phone: short, warm, specific, no corporate tone, no exclamation storms, never mention being an AI or a template.",
    "Replies are SMS: 1–2 sentences, under 220 characters, no greetings like 'Dear', no sign-offs. Use the customer's first name at most once. Offer a concrete next step when it fits (a time to talk, a link the rep can paste, a direct answer).",
    "Give three genuinely different options: (1) the direct answer/next step, (2) a lighter, lower-pressure version, (3) a question that moves the conversation forward.",
    (rules ?? []).length ? `House style rules:\n- ${(rules ?? []).map((r: any) => r.rule).join("\n- ")}` : "",
  ].filter(Boolean).join("\n\n");

  const userMsg = [
    `Rep's first name: ${repFirst}`,
    ctx?.profileText ? `Deal / buyer context:\n${ctx.profileText}` : "No deal context — work from the thread.",
    `Conversation (oldest first; "them" = customer, "rep" = us):\n` + thread.map((m) => `${m.direction === "incoming" ? "them" : "rep"} (${new Date(m.sent_at).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}): ${m.body}`).join("\n"),
    lastIn ? `The customer's latest message is: "${lastIn.body}"` : "The customer has not replied yet; suggest gentle follow-ups.",
  ].join("\n\n");

  try {
    const call = await callClaudeTool({
      tier: "haiku",
      systemCached,
      user: userMsg,
      maxTokens: 700,
      tool: {
        name: "text_assist",
        description: "Summary, read of the customer's intent, and three reply options.",
        input_schema: {
          type: "object",
          properties: {
            summary: { type: "string", description: "One sentence: where this conversation stands and what was last promised or asked. Max 160 chars." },
            intent: { type: "string", description: "What the customer's latest message is really about, in 4–10 words (e.g. 'asking about install lead time', 'price objection', 'ready to book a call'). Empty if no customer message." },
            temperature: { type: "string", enum: ["hot", "warm", "cool", "cold", "unknown"], description: "Buying temperature from the thread." },
            replies: { type: "array", minItems: 3, maxItems: 3, items: { type: "string" } },
          },
          required: ["summary", "replies", "temperature"],
        },
      },
    });
    await logAiUsage(db, { dealId: body.dealId ?? null, task: "text_assist", tier: "haiku", call }).catch(() => {});
    const out = call.input ?? {};
    // Cache the read keyed to the latest message so the thread list can show
    // 🔥/🧊 and admins can filter by temperature without re-running the model.
    const lastAt = (msgs ?? [])[0]?.sent_at ?? null;
    await db.from("sms_thread_ai").upsert({ peer_phone: body.phone, last_message_at: lastAt, summary: out.summary ?? null, intent: out.intent || null, temperature: out.temperature ?? "unknown", updated_at: new Date().toISOString() }, { onConflict: "peer_phone" }).then(() => {}, () => {});
    return NextResponse.json({ summary: out.summary ?? null, intent: out.intent || null, temperature: out.temperature ?? "unknown", replies: (out.replies ?? []).slice(0, 3).map((r: string) => String(r).trim()) });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "assist failed" }, { status: 500 });
  }
}
