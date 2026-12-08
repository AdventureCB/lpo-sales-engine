import { redirect } from "next/navigation";
import { AppShell } from "../components/AppShell";
import { GoalsView } from "../components/GoalsView";
import { getSessionUser } from "@/lib/auth";

export const metadata = { title: "Goals & Forecast · LPO Sales Engine" };

/** Admin: company revenue goal → unit plan → rep targets → leads, spend and the Monte Carlo forecast. */
export default async function GoalsPage() {
  const user = await getSessionUser();
  if (!user) redirect("/login");
  if (user.role !== "admin") redirect("/scoreboard");
  return (
    <AppShell active="/goals" user={{ name: user.repName ?? user.email, role: user.role }}>
      <GoalsView />
    </AppShell>
  );
}
