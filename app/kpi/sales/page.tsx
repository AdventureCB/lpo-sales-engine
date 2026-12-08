import { redirect } from "next/navigation";
import { AppShell } from "../../components/AppShell";
import { KpiSalesView } from "../../components/KpiSalesView";
import { getSessionUser } from "@/lib/auth";

export const metadata = { title: "Sales volume · LPO Sales Engine" };

/** Reached from the Rep KPIs sales tile (not in the menu). Admin-only until the scorecards are approved. */
export default async function KpiSalesPage() {
  const user = await getSessionUser();
  if (!user) redirect("/login");
  if (user.role !== "admin") redirect("/scoreboard");
  return (
    <AppShell active="/kpi" user={{ name: user.repName ?? user.email, role: user.role }}>
      <KpiSalesView />
    </AppShell>
  );
}
