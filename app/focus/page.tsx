import { redirect } from "next/navigation";
import { AppShell } from "../components/AppShell";
import { FocusDashboard } from "../components/FocusDashboard";
import { getSessionUser } from "@/lib/auth";
import { supabaseAdmin } from "@/lib/supabase";

export const metadata = { title: "My Focus · LPO Sales Engine" };

/** Private per-rep KPI page. Admin-only until rep_activity_config.config.rep_focus_enabled is on. */
export default async function FocusPage() {
  const user = await getSessionUser();
  if (!user) redirect("/login");
  if (user.role !== "admin") {
    const { data } = await supabaseAdmin().from("rep_activity_config").select("config").eq("id", true).maybeSingle();
    const c = (data?.config as any) ?? {};
    if (!c.rep_focus_enabled && !c.kpi?.rep_visible) redirect("/scoreboard");
  }
  return (
    <AppShell active="/focus" user={{ name: user.repName ?? user.email, role: user.role }}>
      <FocusDashboard isAdmin={user.role === "admin"} me={user.email} />
    </AppShell>
  );
}
