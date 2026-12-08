import Link from "next/link";
import { UserChip } from "./UserChip";
import { RefreshButton } from "./RefreshButton";
import { NewWindowButton } from "./NewWindowButton";
import { NavGroup } from "./NavGroup";
import { NotificationBell } from "./NotificationBell";
import { OutboxNavBadge } from "./OutboxNavBadge";
import { SideNavV2 } from "./SideNavV2";
import { ThemeToggle } from "./ThemeToggle";
import { ChatDock } from "./ChatDock";
import { InboundTextWatcher } from "./InboundTextWatcher";
import { DeskAwayButton } from "./DeskAwayButton";
import { FocusBar } from "./FocusBar";
import { PriorityFollowupWatcher } from "./PriorityFollowupWatcher";
import { CallDock } from "./CallDock";
import { ToolFocusWatcher } from "./ToolFocusWatcher";

interface NavItem {
  label: string;
  href: string;
  adminOnly?: boolean;
}

const SECTIONS: { header: string | null; collapsible?: boolean; items: NavItem[] }[] = [
  {
    header: "Phone",
    collapsible: true,
    items: [
      { label: "📞 Dialer", href: "/dialer" },
      { label: "🕘 Call log", href: "/call-log" },
      { label: "💬 Text", href: "/texts" },
      { label: "🟢 WhatsApp", href: "/whatsapp" },
    ],
  },
  {
    header: "Sales",
    items: [
      { label: "🔥 Hot List", href: "/hot-list" },
      { label: "📇 CRM", href: "/crm" },
      { label: "📋 Sprint Lists", href: "/lists" },
      { label: "📧 Email List", href: "/email-list" },
      { label: "💵 Deposits", href: "/deposits" },
      { label: "📅 Calendar", href: "/calendar" },
      { label: "📬 Outbox", href: "/outbox" },
      { label: "Scoreboard", href: "/scoreboard" },
      { label: "⚖️ Reviews", href: "/reviews" },
      { label: "Lookup", href: "/lookup" },
      { label: "🏕 Demo Finder", href: "/demo-finder" },
      { label: "🧰 Tools", href: "/tools" },
    ],
  },
  {
    header: "📊 Analytics",
    collapsible: true,
    items: [
      { label: "Overview", href: "/analytics", adminOnly: true },
      { label: "🔍 Google", href: "/analytics/google", adminOnly: true },
      { label: "📘 Meta", href: "/analytics/meta", adminOnly: true },
      { label: "📈 Funnel health", href: "/ad-roi", adminOnly: true },
      { label: "💵 Revenue", href: "/analytics/revenue", adminOnly: true },
      { label: "✉️ Email", href: "/analytics/email", adminOnly: true },
      { label: "🌐 Traffic", href: "/analytics/traffic", adminOnly: true },
      { label: "🧭 Journeys", href: "/analytics/journeys", adminOnly: true },
      { label: "🛻 Build Survey", href: "/analytics/survey", adminOnly: true },
      { label: "👤 Reps", href: "/analytics/reps", adminOnly: true },
    ],
  },
  {
    header: "Admin",
    items: [
      { label: "Quality", href: "/quality", adminOnly: true },
      { label: "⏱ Engagement", href: "/engagement", adminOnly: true },
      { label: "Commissions", href: "/commissions", adminOnly: true },
    ],
  },
  {
    header: "⚙ Settings",
    collapsible: true,
    items: [
      { label: "👤 My Profile", href: "/settings/profile" },
      { label: "👥 Users", href: "/settings/users", adminOnly: true },
      { label: "📞 Phone & Goals", href: "/settings/phone", adminOnly: true },
      { label: "📇 CRM", href: "/settings/crm", adminOnly: true },
      { label: "🔀 Intake", href: "/settings/intake", adminOnly: true },
      { label: "🧠 AI Profiler", href: "/settings/profiler", adminOnly: true },
      { label: "✉️ Comms", href: "/settings/comms", adminOnly: true },
      { label: "📅 Booking", href: "/settings/booking", adminOnly: true },
      { label: "📣 Campaigns", href: "/settings/campaigns" },
    ],
  },
];

export function AppShell({
  active,
  user,
  children,
}: {
  active: string;
  user?: { name: string; role: string } | null;
  children: React.ReactNode;
}) {
  const isAdmin = user?.role === "admin";
  return (
    <div className="shell">
      <aside className="sidenav">
        <div className="logo" title="LPO Sales Engine">
          <div className="mark"><img src="/lp-mark.png" alt="LPO Sales Engine" width={56} height={56} /></div>
        </div>
        <nav className="nav-v1">
          {SECTIONS.map((section) => {
            const items = section.items.filter((t) => !t.adminOnly || isAdmin);
            if (items.length === 0) return null;
            if (section.collapsible && section.header) {
              return <NavGroup key={section.header} header={section.header} items={items} active={active} />;
            }
            return (
              <div className="navsec" key={section.header ?? "main"}>
                {section.header && <h5>{section.header}</h5>}
                {items.map((t) => (
                  <Link
                    key={t.href}
                    href={t.href}
                    className={active === t.href ? "active" : ""}
                    style={t.href === "/outbox" ? { display: "flex", alignItems: "center", gap: 6 } : undefined}
                  >
                    {t.label}
                    {t.href === "/outbox" && <OutboxNavBadge />}
                  </Link>
                ))}
              </div>
            );
          })}
        </nav>
        {/* v2 skin: reorganised nav with line icons (swapped in by CSS; v1 nav stays for the default UI) */}
        <SideNavV2 active={active} isAdmin={isAdmin} />
        {/* Pinned: the nav scrolls above it, these stay put (Kyle 12/5, 12/8) */}
        <FocusBar isAdmin={isAdmin} />
        <DeskAwayButton />
        <div className="sidefoot">
          <NotificationBell />
          {user ? (
            <UserChip name={user.name} role={user.role} />
          ) : (
            <div className="userchip">
              <span>Team view</span>
            </div>
          )}
          <div className="sidebtns">
            <NewWindowButton />
            <RefreshButton />
            <ThemeToggle />
          </div>
        </div>
      </aside>
      <main>{children}</main>
      <ChatDock />
      <InboundTextWatcher />
      <PriorityFollowupWatcher />
      <CallDock />
      <ToolFocusWatcher />
    </div>
  );
}
