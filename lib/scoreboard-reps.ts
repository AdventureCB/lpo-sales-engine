import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * Who belongs on the scoreboard (Kyle 12/4): active reps who still have a
 * login AND whose login is a sales role. Deleted users (auth + app_users row
 * gone) and admins (Gabi, Kecia, Cainen…) drop out even if their reps row is
 * still flagged active — the reps row is also used for phone lines, deal
 * ownership and history, so it can't simply be deleted with the user.
 */
export async function scoreboardReps(db: SupabaseClient): Promise<{ id: string; name: string; email: string | null }[]> {
  const [{ data: reps }, { data: users }] = await Promise.all([
    db.from("reps").select("id, name, email, active, sort_order").eq("active", true).order("sort_order"),
    db.from("app_users").select("email, rep_id, role"),
  ]);
  const salesByRep = new Set<string>();
  const salesByEmail = new Set<string>();
  for (const u of users ?? []) {
    if (u.role !== "sales") continue;
    if (u.rep_id) salesByRep.add(u.rep_id);
    if (u.email) salesByEmail.add(String(u.email).toLowerCase());
  }
  return (reps ?? [])
    .filter((r) => salesByRep.has(r.id) || (r.email && salesByEmail.has(String(r.email).toLowerCase())))
    .map((r) => ({ id: r.id, name: r.name, email: r.email }));
}
