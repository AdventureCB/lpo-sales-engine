import { redirect } from "next/navigation";
import { AppShell } from "../components/AppShell";
import { InboxWorkspace } from "../components/InboxWorkspace";
import { getSessionUser } from "@/lib/auth";

export const metadata = { title: "Gorgias · LPO Sales Engine" };

export default async function InboxPage() {
  const user = await getSessionUser();
  if (!user) redirect("/login");
  return (
    <AppShell active="/inbox" user={{ name: user.repName ?? user.email, role: user.role }}>
      <InboxWorkspace isAdmin={user.role === "admin"} me={user.email} />
    </AppShell>
  );
}
