import { redirect } from "next/navigation";
import { AppShell } from "../components/AppShell";
import { KpiDashboard } from "../components/KpiDashboard";
import { getSessionUser } from "@/lib/auth";

export const metadata = { title: "Rep KPIs · LPO Sales Engine" };

/** Admin-only until the scorecards are approved (kpi.rep_visible then gets a rep view). */
export default async function KpiPage() {
  const user = await getSessionUser();
  if (!user) redirect("/login");
  if (user.role !== "admin") redirect("/scoreboard");
  return (
    <AppShell active="/kpi" user={{ name: user.repName ?? user.email, role: user.role }}>
      <KpiDashboard />
    </AppShell>
  );
}
