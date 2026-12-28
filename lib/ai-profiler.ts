import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * AI deal-profiler config + model routing + cost model. No API calls here —
 * this is the tunable policy the extraction engine reads. Scope toggles let
 * Kyle control exactly which deals the model looks at; lost/won are NEVER
 * eligible (hard rule, not a toggle).
 */

// Task → model tier. Bulk work runs on the cheap tier; the expensive tiers
// are reserved for on-demand deep dives and the rare taxonomy critic.
export type ModelTier = "haiku" | "sonnet" | "opus";
// Current generation per Anthropic's model page on 12/22/2026 (Kyle: "i want
// to be on the current model"): Haiku 5.5, Sonnet 5.6, Opus 5.6. Aliases,
// not dated snapshots, so Anthropic's point releases roll in on their own.
export const MODEL_IDS: Record<ModelTier, string> = {
  haiku: "claude-haiku-5-5",
  sonnet: "claude-sonnet-5-6",
  opus: "claude-opus-5-6",
};

// API list price per MILLION tokens (USD), from Anthropic's model page on
// 12/22/2026: Haiku 5.5 $0.10/$0.50, Sonnet 5.6 $2/$10, Opus 5.6 $4/$20;
// cache reads ≈ 10% of input. Used only to estimate/record cost_cents; the
// source of truth for spend is summed ai_usage rows.
export const PRICE_PER_MTOK: Record<ModelTier, { in: number; out: number; cacheRead: number }> = {
  haiku: { in: 0.1, out: 0.5, cacheRead: 0.01 },
  sonnet: { in: 2, out: 10, cacheRead: 0.2 },
  opus: { in: 4, out: 20, cacheRead: 0.4 },
};

export function estimateCostCents(
  tier: ModelTier,
  tokensIn: number,
  tokensOut: number,
  cacheReadTokens = 0
): number {
  const p = PRICE_PER_MTOK[tier];
  const dollars =
    ((tokensIn - cacheReadTokens) * p.in + cacheReadTokens * p.cacheRead + tokensOut * p.out) / 1_000_000;
  return dollars * 100;
}

export type AiProfilerConfig = {
  enabled: boolean;
  // Scope — which OPEN deals are eligible (lost/won always excluded in code).
  pipelines: string[]; // pipeline names to include; [] = all active pipelines
  require_transcript: boolean; // only profile deals with real call material (cost control)
  active_days: number; // only deals with activity within N days (0 = ignore)
  min_value_cents: number | null;
  // Cost governance
  debounce_hours: number; // don't re-run a deal more often than this
  monthly_budget_cents: number; // soft cap; engine pauses new runs past it
  lazy_only: boolean; // true = only profile a deal when opened/requested (no backfill sweep)
  steering_enabled: boolean; // master switch: validated+approved hypotheses steer scripts/drafts/next-actions/hot-list
  // Model routing per task
  models: { extract: ModelTier; revalidate: ModelTier; deepdive: ModelTier; critic: ModelTier; call_script: ModelTier; drafts: ModelTier; review: ModelTier };
};

export const DEFAULT_AI_CONFIG: AiProfilerConfig = {
  enabled: false, // off until an ANTHROPIC_API_KEY is set and Kyle flips it on
  pipelines: [], // all active pipelines
  require_transcript: true,
  active_days: 30,
  min_value_cents: null,
  debounce_hours: 24,
  monthly_budget_cents: 4000, // $40/mo soft cap (Kyle 12/28; was $20 — never enforced before the 1,000-row fix)
  lazy_only: true, // profile on deal-open; no upfront backfill burn
  steering_enabled: false, // OFF until Kyle flips it on the 🔬 dashboard
  // call_script runs per dial-cycle preload → cheap tier; drafts are
  // customer-facing prose on manual request → quality tier.
  models: { extract: "haiku", revalidate: "haiku", deepdive: "sonnet", critic: "sonnet", call_script: "haiku", drafts: "sonnet", review: "sonnet" },
};

const CONFIG_KEY = "ai_profiler_config";

export async function loadAiConfig(db: SupabaseClient): Promise<AiProfilerConfig> {
  const { data } = await db.from("crm_sync_state").select("value").eq("key", CONFIG_KEY).maybeSingle();
  const c = (data?.value ?? {}) as Partial<AiProfilerConfig>;
  return { ...DEFAULT_AI_CONFIG, ...c, models: { ...DEFAULT_AI_CONFIG.models, ...(c.models ?? {}) } };
}

export async function saveAiConfig(db: SupabaseClient, patch: Partial<AiProfilerConfig>): Promise<AiProfilerConfig> {
  const merged = { ...(await loadAiConfig(db)), ...patch };
  await db
    .from("crm_sync_state")
    .upsert({ key: CONFIG_KEY, value: merged, updated_at: new Date().toISOString() }, { onConflict: "key" });
  return merged;
}

/** Month-to-date AI spend in cents (source of truth for the budget). */
export async function monthToDateSpendCents(db: SupabaseClient): Promise<number> {
  const since = new Date();
  since.setUTCDate(1);
  since.setUTCHours(0, 0, 0, 0);
  // Page through every row: a plain select stops at PostgREST's 1,000-row cap,
  // which with ~4,700 calls a month meant the cap only ever saw the first
  // thousand (~$12) and the $20 soft cap never tripped (found 12/22 — spend
  // was $58 with reviews still running).
  let total = 0;
  for (let from = 0; ; from += 1000) {
    const { data } = await db.from("ai_usage").select("cost_cents").gte("created_at", since.toISOString()).order("created_at").range(from, from + 999);
    for (const r of data ?? []) total += Number(r.cost_cents ?? 0);
    if ((data ?? []).length < 1000) break;
  }
  return total;
}
