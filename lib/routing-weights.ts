import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * Weighted lead routing (Kyle 12/4 — see migration 00197).
 *
 *   share_i = clamp( score_i × backlog_i / Σ , floor, ceiling )
 *   score   = attempt_weight × attempt_rate + contact_weight × contact_rate
 *   over the rep's last N WORKING days (Mon–Fri, minus away days, minus days
 *   the whole team was dark), recomputed nightly.
 *   - fewer than min_leads in the window → blended 50/50 with the team average
 *   - away today → skipped by rotation entirely; last share frozen for return
 *   - backlog_i = 1 if untouched recent leads ≤ backlog_full, 0.5 if ≤ backlog_half, else 0.25
 *
 * Preview mode (config.enabled=false): everything is computed and displayed,
 * routing stays equal. When enabled, nextIntakeOwner uses pickWeightedOwner
 * (smooth weighted round-robin per engine, deterministic).
 */

export interface RoutingConfig {
  enabled: boolean;
  attempt_weight: number; contact_weight: number;
  floor: number; ceiling: number;
  backlog_full: number; backlog_half: number;
  min_leads: number; working_days: number;
}
export const DEFAULT_ROUTING: RoutingConfig = { enabled: false, attempt_weight: 0.7, contact_weight: 0.3, floor: 0.15, ceiling: 0.6, backlog_full: 10, backlog_half: 25, min_leads: 10, working_days: 7 };

const PT = "America/Los_Angeles";
const dateInPT = (d: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: PT, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
const todayPT = () => dateInPT(new Date());
const addDays = (iso: string, n: number) => { const d = new Date(`${iso}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const isWeekend = (iso: string) => { const w = new Date(`${iso}T12:00:00Z`).getUTCDay(); return w === 0 || w === 6; };

export async function getRoutingConfig(db: SupabaseClient): Promise<RoutingConfig> {
  const { data } = await db.from("crm_sync_state").select("value").eq("key", "routing_weights_config").maybeSingle();
  return { ...DEFAULT_ROUTING, ...((data?.value as Partial<RoutingConfig>) ?? {}) };
}

/** Rep ids away on a given Pacific date (default today). */
export async function awayRepIds(db: SupabaseClient, onDate = todayPT()): Promise<Set<string>> {
  const { data } = await db.from("rep_away").select("rep_id, start_date, end_date").is("cleared_at", null).lte("start_date", onDate);
  return new Set((data ?? []).filter((r: any) => !r.end_date || r.end_date >= onDate).map((r: any) => r.rep_id as string));
}

/** Away date set per rep over a span (for excluding days from the rate window). */
async function awayDaysByRep(db: SupabaseClient, from: string, to: string): Promise<Map<string, Set<string>>> {
  const { data } = await db.from("rep_away").select("rep_id, start_date, end_date").is("cleared_at", null).lte("start_date", to);
  const out = new Map<string, Set<string>>();
  for (const r of (data ?? []) as any[]) {
    const end = r.end_date ?? to;
    for (let d = r.start_date < from ? from : r.start_date; d <= end && d <= to; d = addDays(d, 1)) {
      if (!out.has(r.rep_id)) out.set(r.rep_id, new Set());
      out.get(r.rep_id)!.add(d);
    }
  }
  return out;
}

export interface RepWeight {
  rep_id: string; pipedrive_user_id: number | null; name: string;
  window_days: number; leads: number; attempted: number; contacted: number; untouched: number;
  attempt_rate: number | null; contact_rate: number | null; score: number | null; backlog_factor: number;
  raw_share: number; share: number; away: boolean; blended: boolean;
  details: Record<string, unknown>;
}

/** Nightly: compute and store every routable rep's share. */
export async function computeRoutingWeights(db: SupabaseClient): Promise<{ computedOn: string; weights: RepWeight[]; config: RoutingConfig }> {
  const cfg = await getRoutingConfig(db);
  const today = todayPT();
  const [{ data: reps }, { data: users }] = await Promise.all([
    db.from("reps").select("id, name, pipedrive_user_id").eq("active", true).not("pipedrive_user_id", "is", null),
    db.from("app_users").select("email, rep_id, role"),
  ]);
  const salesRepIds = new Set((users ?? []).filter((u: any) => u.role === "sales" && u.rep_id).map((u: any) => u.rep_id));
  const routable = (reps ?? []).filter((r: any) => salesRepIds.has(r.id));
  if (!routable.length) return { computedOn: today, weights: [], config: cfg };

  // Pull 30 calendar days so 7 working days survive weekends + away days.
  const from = addDays(today, -30);
  const { data: rows } = await db.rpc("routing_weight_inputs", { p_from: `${from}T00:00:00-08:00`, p_to: `${addDays(today, 1)}T00:00:00-08:00` });
  const { data: backlog } = await db.rpc("routing_backlog", { p_days: 7 });
  const away = await awayDaysByRep(db, from, today);
  const awayToday = await awayRepIds(db, today);
  const { data: prevRows } = await db.from("routing_weights").select("rep_id, share, computed_on").order("computed_on", { ascending: false }).limit(200);
  const prevShare = new Map<string, number>();
  for (const p of prevRows ?? []) if (!prevShare.has(p.rep_id)) prevShare.set(p.rep_id, Number(p.share));

  // Team-dark days (holidays): no attempts by anyone → excluded for everyone.
  const byDay = new Map<string, { leads: number; attempted: number }>();
  for (const r of (rows ?? []) as any[]) { const d = byDay.get(r.day) ?? { leads: 0, attempted: 0 }; d.leads += Number(r.leads); d.attempted += Number(r.attempted); byDay.set(r.day, d); }
  const teamDark = new Set([...byDay.entries()].filter(([, v]) => v.leads > 0 && v.attempted === 0).map(([d]) => d));

  const weights: RepWeight[] = [];
  for (const rep of routable as any[]) {
    const mine = ((rows ?? []) as any[]).filter((r) => r.rep_id === rep.id);
    const myAway = away.get(rep.id) ?? new Set<string>();
    // Walk back from yesterday collecting working days.
    const days: string[] = [];
    for (let d = addDays(today, -1); days.length < cfg.working_days && d >= from; d = addDays(d, -1)) {
      if (isWeekend(d) || myAway.has(d) || teamDark.has(d)) continue;
      days.push(d);
    }
    const inWin = mine.filter((r) => days.includes(r.day));
    const leads = inWin.reduce((a, r) => a + Number(r.leads), 0);
    const attempted = inWin.reduce((a, r) => a + Number(r.attempted), 0);
    const contacted = inWin.reduce((a, r) => a + Number(r.contacted), 0);
    const untouched = Number(((backlog ?? []) as any[]).find((b) => b.rep_id === rep.id)?.untouched ?? 0);
    const attempt_rate = leads ? attempted / leads : null;
    const contact_rate = leads ? contacted / leads : null;
    const score = leads ? cfg.attempt_weight * attempt_rate! + cfg.contact_weight * contact_rate! : null;
    const backlog_factor = untouched <= cfg.backlog_full ? 1 : untouched <= cfg.backlog_half ? 0.5 : 0.25;
    weights.push({
      rep_id: rep.id, pipedrive_user_id: rep.pipedrive_user_id, name: rep.name,
      window_days: days.length, leads, attempted, contacted, untouched, attempt_rate, contact_rate, score, backlog_factor,
      raw_share: 0, share: 0, away: awayToday.has(rep.id), blended: leads < cfg.min_leads,
      details: { days, awayDays: [...myAway].filter((d) => d >= from).sort(), teamDark: [...teamDark].sort() },
    });
  }

  // Blend thin samples toward the team average score.
  const scored = weights.filter((w) => w.score != null);
  const teamAvg = scored.length ? scored.reduce((a, w) => a + w.score!, 0) / scored.length : 0.5;
  for (const w of weights) {
    const base = w.score == null ? teamAvg : w.blended ? (w.score + teamAvg) / 2 : w.score;
    w.details.effective_score = base;
    w.raw_share = Math.max(base, 0.01) * w.backlog_factor;
  }
  // Normalise among reps NOT away (away reps keep their previous share, frozen).
  const active = weights.filter((w) => !w.away);
  const total = active.reduce((a, w) => a + w.raw_share, 0) || 1;
  for (const w of active) w.raw_share = w.raw_share / total;
  // Clamp to floor/ceiling, then renormalise so shares sum to 1.
  for (const w of active) w.share = Math.min(cfg.ceiling, Math.max(cfg.floor, w.raw_share));
  const clampedTotal = active.reduce((a, w) => a + w.share, 0) || 1;
  for (const w of active) w.share = w.share / clampedTotal;
  for (const w of weights) if (w.away) w.share = prevShare.get(w.rep_id) ?? (1 / Math.max(1, weights.length));

  await db.from("routing_weights").upsert(weights.map((w) => ({
    computed_on: today, rep_id: w.rep_id, pipedrive_user_id: w.pipedrive_user_id, window_days: w.window_days,
    leads: w.leads, attempted: w.attempted, contacted: w.contacted, untouched: w.untouched,
    attempt_rate: w.attempt_rate, contact_rate: w.contact_rate, score: w.score, backlog_factor: w.backlog_factor,
    raw_share: w.raw_share, share: w.share, away: w.away, blended: w.blended, details: w.details, computed_at: new Date().toISOString(),
  })), { onConflict: "computed_on,rep_id" });
  return { computedOn: today, weights, config: cfg };
}

/** Latest stored shares keyed by Pipedrive user id. */
export async function latestShares(db: SupabaseClient): Promise<Map<number, number>> {
  const { data: latest } = await db.from("routing_weights").select("computed_on").order("computed_on", { ascending: false }).limit(1).maybeSingle();
  if (!latest) return new Map();
  const { data } = await db.from("routing_weights").select("pipedrive_user_id, share").eq("computed_on", latest.computed_on);
  return new Map((data ?? []).filter((r: any) => r.pipedrive_user_id != null).map((r: any) => [Number(r.pipedrive_user_id), Number(r.share)]));
}

/**
 * Smooth weighted round-robin (nginx's algorithm): each pick adds every
 * candidate's weight to its running balance, picks the highest balance, then
 * subtracts the total. Deterministic — a 50/35/15 split comes out 50/35/15
 * on the first 20 picks, not just in expectation. Balances live per engine.
 */
export async function pickWeightedOwner(db: SupabaseClient, key: string, candidates: { pipedrive_id: number }[], shares: Map<number, number>): Promise<number | null> {
  if (!candidates.length) return null;
  const { data: st } = await db.from("crm_sync_state").select("value").eq("key", key).maybeSingle();
  const bal: Record<string, number> = { ...(((st?.value as any)?.balances as Record<string, number>) ?? {}) };
  const w = (id: number) => Math.max(0.01, shares.get(id) ?? 1 / candidates.length);
  const total = candidates.reduce((a, c) => a + w(c.pipedrive_id), 0);
  let best: { id: number; b: number } | null = null;
  for (const c of candidates) {
    const b = (bal[c.pipedrive_id] ?? 0) + w(c.pipedrive_id);
    bal[c.pipedrive_id] = b;
    if (!best || b > best.b) best = { id: c.pipedrive_id, b };
  }
  bal[best!.id] -= total;
  // Drop balances for reps no longer in the pool so they don't bank picks.
  for (const k of Object.keys(bal)) if (!candidates.some((c) => String(c.pipedrive_id) === k)) delete bal[k];
  await db.from("crm_sync_state").upsert({ key, value: { balances: bal }, updated_at: new Date().toISOString() }, { onConflict: "key" });
  return best!.id;
}
