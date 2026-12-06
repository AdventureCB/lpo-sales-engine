import { redirect } from "next/navigation";
import { AppShell } from "../../components/AppShell";
import { ProfileView } from "../../components/ProfileView";
import { MyBookingAvailability } from "../../components/MyBookingAvailability";
import { AwayCard } from "../../components/AwayCard";
import { GorgiasKeyCard } from "../../components/GorgiasKeyCard";
import { getSessionUser } from "@/lib/auth";

export const metadata = { title: "My Profile · LPO Sales Engine" };

export default async function ProfilePage() {
  const user = await getSessionUser();
  if (!user) redirect("/login");
  return (
    <AppShell active="/settings/profile" user={{ name: user.repName ?? user.email, role: user.role }}>
      <ProfileView isAdmin={user.role === "admin"} />
      {/* PTO / sick switch: out of every rotation + the booking link while away. */}
      {user.repId && <AwayCard />}
      {/* Own Gorgias key → inbox replies carry the rep's name (docs/gorgias-integration.md). */}
      <GorgiasKeyCard />
      {/* Guides manage their own "Schedule with a Gravel Guide" hours here. */}
      {user.repId && <MyBookingAvailability />}
    </AppShell>
  );
}
