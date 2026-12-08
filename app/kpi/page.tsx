import { redirect } from "next/navigation";
import { AppShell } from "../components/AppShell";
import { KpiDashboard } from "../components/KpiDashboard";
import { getSessionUser } from "@/lib/auth";
import { supabaseAdmin } from "@/lib/supabase";

export const metadata = { title: "Rep KPIs · LPO Sales Engine" };

/** Admins see every rep; reps see only their own card, and only once kpi.rep_visible is on. */
export default async function KpiPage() {
  const user = await getSessionUser();
  if (!user) redirect("/login");
  if (user.role !== "admin") {
    const { data } = await supabaseAdmin().from("rep_activity_config").select("config").eq("id", true).maybeSingle();
    if (!(data?.config as any)?.kpi?.rep_visible || !user.repId) redirect("/scoreboard");
  }
  return (
    <AppShell active="/kpi" user={{ name: user.repName ?? user.email, role: user.role }}>
      <KpiDashboard isAdmin={user.role === "admin"} />
    </AppShell>
  );
}
