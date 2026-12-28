import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { env } from "./env";
import { MODEL_IDS, type ModelTier, estimateCostCents } from "./ai-profiler";

/**
 * Thin Anthropic Messages client. Structured output is forced via a single
 * tool (tool_choice), so the model must return schema-valid JSON. The big
 * reusable context (the taxonomy) is passed as a cached system block so we
 * only pay full price for it once per ~5-min window. Every call records
 * tokens + cost to ai_usage — the budget is a measured number, not a guess.
 */

const API = "https://api.anthropic.com/v1/messages";
const VERSION = "2023-06-01";

export interface ClaudeToolCall {
  input: any; // validated tool input (the structured output)
  usage: { input: number; output: number; cacheRead: number; cacheWrite: number };
  costCents: number;
  model: string;
}

export async function callClaudeTool(opts: {
  tier: ModelTier;
  systemCached: string; // the reusable, cached context (taxonomy + instructions)
  systemLive?: string; // small non-cached preamble, optional
  user: string; // the per-request payload (this deal)
  tool: { name: string; description: string; input_schema: any };
  maxTokens?: number;
}): Promise<ClaudeToolCall> {
  const model = MODEL_IDS[opts.tier];
  // Sonnet 5.6 / Opus 5.6 run adaptive thinking always-on and reject a forced
  // tool_choice ("type tool and any are not supported for this model" —
  // every Sonnet-tier call failed after the 12/22 model switch). They take
  // `auto` plus an explicit instruction, and we retry once if the model
  // answers in prose. Haiku still accepts the forced choice, which is the
  // most reliable way to get schema-valid JSON, so it keeps it.
  const forcedOk = opts.tier === "haiku";
  const mustCall = `Respond ONLY by calling the "${opts.tool.name}" tool with a complete, schema-valid input. Do not write prose.`;
  const system: any[] = [];
  if (opts.systemLive || !forcedOk) system.push({ type: "text", text: [opts.systemLive, forcedOk ? null : mustCall].filter(Boolean).join("\n\n") });
  system.push({ type: "text", text: opts.systemCached, cache_control: { type: "ephemeral" } });

  const request = async (nudge: string | null) => {
    const res = await fetch(API, {
      method: "POST",
      headers: {
        "x-api-key": env("ANTHROPIC_API_KEY"),
        "anthropic-version": VERSION,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        model,
        // Adaptive-thinking models spend output tokens thinking before the tool
        // call; the first Sonnet 5.6 reviews hit a 2,000 cap and only the retry
        // landed (ledger 12/28). Headroom is free unless used.
        max_tokens: forcedOk ? (opts.maxTokens ?? 4000) : Math.max(opts.maxTokens ?? 4000, 8000),
        system,
        messages: [{ role: "user", content: nudge ? `${opts.user}\n\n${nudge}` : opts.user }],
        tools: [opts.tool],
        tool_choice: forcedOk ? { type: "tool", name: opts.tool.name } : { type: "auto" },
      }),
    });
    if (!res.ok) {
      const body = await res.text();
      throw new Error(`Anthropic ${res.status}: ${body.slice(0, 400)}`);
    }
    return res.json();
  };
  let data = await request(null);
  let toolUse = (data.content ?? []).find((c: any) => c.type === "tool_use");
  if (!toolUse && !forcedOk) {
    // Prose instead of a tool call — ask once more, bluntly.
    data = await request(`Your previous reply did not call the tool. Call "${opts.tool.name}" now; output nothing else.`);
    toolUse = (data.content ?? []).find((c: any) => c.type === "tool_use");
  }
  if (!toolUse) throw new Error("no tool_use in response");

  const u = data.usage ?? {};
  const usage = {
    input: u.input_tokens ?? 0,
    output: u.output_tokens ?? 0,
    cacheRead: u.cache_read_input_tokens ?? 0,
    cacheWrite: u.cache_creation_input_tokens ?? 0,
  };
  // Cost: full-price non-cached input (incl. cache writes) + discounted reads + output.
  const totalIn = usage.input + usage.cacheRead + usage.cacheWrite;
  const costCents = estimateCostCents(opts.tier, totalIn, usage.output, usage.cacheRead);
  return { input: toolUse.input, usage, costCents, model };
}

/** Record one model call to the ai_usage ledger. Never throws. */
export async function logAiUsage(
  db: SupabaseClient,
  row: { dealId?: string | null; task: string; tier: ModelTier; call: ClaudeToolCall }
): Promise<void> {
  try {
    await db.from("ai_usage").insert({
      deal_id: row.dealId ?? null,
      task: row.task,
      model: row.call.model,
      tokens_in: row.call.usage.input + row.call.usage.cacheWrite,
      tokens_out: row.call.usage.output,
      cache_read_tokens: row.call.usage.cacheRead,
      cost_cents: row.call.costCents,
    });
  } catch (e) {
    console.error("ai_usage log failed", e);
  }
}
