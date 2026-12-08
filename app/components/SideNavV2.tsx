"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import { NavIcon } from "./NavIcon";
import { TextNavBadge } from "./TextNavBadge";
import { OutboxNavBadge } from "./OutboxNavBadge";

/**
 * v2 sidebar (admin-preview skin). Reorganised for quick navigation:
 *   - Today      what a rep touches all day (dialer, texts, lists, calendar…)
 *   - Pipeline   finding and working deals
 *   - Analytics  (admin) read-only insight pages, most-used first
 *   - Admin      (admin) team ops
 *   - (Settings pages live under Admin; My Profile is the ⚙ in the footer)
 * Monochrome line icons instead of emoji; a type-to-jump filter at the top;
 * groups remember open/closed per machine and auto-open around the active page.
 * The v1 nav is untouched — this is rendered alongside it and swapped by CSS.
 */

interface Item { label: string; href: string; icon: string; adminOnly?: boolean; hint?: string; kpi?: boolean }
interface Group { key: string; title: string; items: Item[]; adminOnly?: boolean; collapsedByDefault?: boolean }

const GROUPS: Group[] = [
  { key: "dashboard", title: "Dashboard", items: [
    { label: "Scoreboard", href: "/scoreboard", icon: "trophy" },
    { label: "Rep KPIs", href: "/kpi", icon: "trend", kpi: true },
    { label: "Goals & Forecast", href: "/goals", icon: "compass", adminOnly: true }, // admins always; reps once kpi.rep_visible (shown as "My KPIs")
  ] },
  { key: "today", title: "Today", items: [
    { label: "Dialer", href: "/dialer", icon: "phone" },
    { label: "Texts", href: "/texts", icon: "message" },
    { label: "Gorgias", href: "/inbox", icon: "inbox", hint: "team@ email" },
    { label: "Call log", href: "/call-log", icon: "clock" },
    { label: "Hot List", href: "/hot-list", icon: "flame" },
    { label: "Sprint Lists", href: "/lists", icon: "list" },
    { label: "Email List", href: "/email-list", icon: "mail" },
    { label: "Calendar", href: "/calendar", icon: "calendar" },
    { label: "Outbox", href: "/outbox", icon: "send" },
  ] },
  { key: "pipeline", title: "Pipeline", items: [
    { label: "CRM", href: "/crm", icon: "contacts" },
    { label: "Deposits", href: "/deposits", icon: "dollar" },
    { label: "Reviews", href: "/reviews", icon: "scale" },
    { label: "Lookup", href: "/lookup", icon: "search" },
    { label: "Demo Finder", href: "/demo-finder", icon: "tent" },
    { label: "WhatsApp", href: "/whatsapp", icon: "whatsapp" },
    { label: "Tools", href: "/tools", icon: "wrench" },
    { label: "Campaign settings", href: "/settings/campaigns", icon: "megaphone" },
  ] },
  { key: "analytics", title: "Analytics", adminOnly: true, items: [
    { label: "Overview", href: "/analytics", icon: "chart" },
    { label: "Funnel health", href: "/ad-roi", icon: "trend" },
    { label: "Reps", href: "/analytics/reps", icon: "users" },
    { label: "Journeys", href: "/analytics/journeys", icon: "route" },
    { label: "Build Survey", href: "/analytics/survey", icon: "truck" },
    { label: "Revenue", href: "/analytics/revenue", icon: "dollar" },
    { label: "Google", href: "/analytics/google", icon: "search" },
    { label: "Meta", href: "/analytics/meta", icon: "megaphone" },
    { label: "Email", href: "/analytics/email", icon: "mail" },
    { label: "Traffic", href: "/analytics/traffic", icon: "globe" },
  ] },
  { key: "admin", title: "Admin", adminOnly: true, items: [
    { label: "Quality", href: "/quality", icon: "shield" },
    { label: "Engagement", href: "/engagement", icon: "activity" },
    { label: "Commissions", href: "/commissions", icon: "percent" },
    // Settings (12/5: no separate Settings group — My Profile is the ⚙ in the footer)
    { label: "Users", href: "/settings/users", icon: "users" },
    { label: "Phone & Goals", href: "/settings/phone", icon: "sliders" },
    { label: "CRM settings", href: "/settings/crm", icon: "database" },
    { label: "Intake & routing", href: "/settings/intake", icon: "merge" },
    { label: "AI Profiler", href: "/settings/profiler", icon: "brain" },
    { label: "Comms", href: "/settings/comms", icon: "message" },
    { label: "Booking", href: "/settings/booking", icon: "calendar" },
  ] },
];

export function SideNavV2({ active, isAdmin, repKpis = false }: { active: string; isAdmin: boolean; repKpis?: boolean }) {
  const [q, setQ] = useState("");
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const inputRef = useRef<HTMLInputElement>(null);
  const groups = useMemo(() => GROUPS.filter((g) => !g.adminOnly || isAdmin).map((g) => ({
    ...g,
    items: g.items
      .filter((i) => (i.kpi ? isAdmin || repKpis : !i.adminOnly || isAdmin))
      .map((i) => (i.kpi && !isAdmin ? { ...i, label: "My KPIs" } : i)),
  })).filter((g) => g.items.length), [isAdmin, repKpis]);

  useEffect(() => {
    const next: Record<string, boolean> = {};
    for (const g of groups) {
      const containsActive = g.items.some((i) => i.href === active);
      let saved: string | null = null;
      try { saved = localStorage.getItem(`nav2:${g.key}`); } catch {}
      next[g.key] = containsActive || (saved != null ? saved === "1" : !g.collapsedByDefault);
    }
    setOpen(next);
  }, [groups, active]);

  // "/" focuses the jump box when not typing elsewhere.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "/" || e.metaKey || e.ctrlKey || e.altKey) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable)) return;
      e.preventDefault(); inputRef.current?.focus();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const toggle = (key: string) => setOpen((o) => { const v = !o[key]; try { localStorage.setItem(`nav2:${key}`, v ? "1" : "0"); } catch {} return { ...o, [key]: v }; });
  const needle = q.trim().toLowerCase();
  const matches = needle ? groups.flatMap((g) => g.items.filter((i) => i.label.toLowerCase().includes(needle) || g.title.toLowerCase().includes(needle)).map((i) => ({ ...i, group: g.title }))) : [];

  const link = (i: Item, extra?: React.ReactNode) => (
    <Link key={i.href} href={i.href} className={`nav2-link${active === i.href ? " active" : ""}`} onClick={() => setQ("")}>
      <NavIcon name={i.icon} />
      <span className="nav2-label">{i.label}</span>
      {i.href === "/texts" && <TextNavBadge />}
      {i.href === "/outbox" && <OutboxNavBadge />}
      {extra}
    </Link>
  );

  return (
    <nav className="nav-v2" aria-label="Main">
      <div className="nav2-jump">
        <NavIcon name="search" size={14} />
        <input
          ref={inputRef}
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter" && matches[0]) { window.location.href = matches[0].href; } if (e.key === "Escape") setQ(""); }}
          placeholder="Jump to…"
          aria-label="Jump to a page"
        />
        <kbd>/</kbd>
      </div>
      {needle ? (
        <div className="nav2-group open">
          <div className="nav2-head"><span>{matches.length ? "Matches" : "No matches"}</span></div>
          {matches.map((m) => link(m, <span className="nav2-where">{m.group}</span>))}
        </div>
      ) : (
        groups.map((g) => (
          <div key={g.key} className={`nav2-group${open[g.key] ? " open" : ""}`}>
            <button type="button" className="nav2-head" onClick={() => toggle(g.key)} aria-expanded={!!open[g.key]}>
              <span>{g.title}</span>
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" className="nav2-chev"><path d="m6 9 6 6 6-6" /></svg>
            </button>
            {open[g.key] && g.items.map((i) => link(i))}
          </div>
        ))
      )}
    </nav>
  );
}
