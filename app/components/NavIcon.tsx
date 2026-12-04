/**
 * Monochrome line icons for the v2 sidebar (16px, 1.75 stroke, currentColor).
 * Hand-kept subset in the Lucide style — no icon package, no emoji.
 */
const PATHS: Record<string, string> = {
  phone: "M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1.9.4 1.8.7 2.6a2 2 0 0 1-.5 2.1L8.1 9.7a16 16 0 0 0 6 6l1.3-1.3a2 2 0 0 1 2.1-.4c.8.3 1.7.6 2.6.7a2 2 0 0 1 1.7 2z",
  clock: "M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z M12 6v6l4 2",
  message: "M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z",
  flame: "M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.4-.5-2-1-3-1.1-2.1-.2-4 2-5 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 1 1-14 0c0-1.2.2-2.4 1-3.5.5 1.5 1.5 2 2.5 2z",
  contacts: "M4 4h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H4z M4 9h4 M4 15h4 M12 11a2 2 0 1 0 0-4 2 2 0 0 0 0 4z M8.5 18c.5-2 2-3 3.5-3s3 1 3.5 3",
  list: "M9 6h11 M9 12h11 M9 18h11 M4 6l1 1 2-2 M4 12l1 1 2-2 M4 18l1 1 2-2",
  mail: "M4 4h16a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z M22 6l-10 7L2 6",
  dollar: "M12 2v20 M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6",
  calendar: "M3 5h18v16H3z M3 10h18 M8 3v4 M16 3v4",
  send: "M22 2 11 13 M22 2l-7 20-4-9-9-4z",
  trophy: "M8 21h8 M12 17v4 M7 4h10v5a5 5 0 0 1-10 0z M7 6H4a3 3 0 0 0 3 5 M17 6h3a3 3 0 0 1-3 5",
  scale: "M12 3v18 M5 21h14 M3 9l4-6 4 6a4 4 0 0 1-8 0z M13 9l4-6 4 6a4 4 0 0 1-8 0z",
  search: "M11 19a8 8 0 1 0 0-16 8 8 0 0 0 0 16z M21 21l-4.3-4.3",
  tent: "M3.5 21 12 3l8.5 18 M12 3v18 M7 21l5-9 5 9",
  wrench: "M14.7 6.3a4 4 0 0 0 5 5l-9 9a2.1 2.1 0 0 1-3-3l9-9z M14.7 6.3 18 3l3 3-3.3 3.3",
  chart: "M3 3v18h18 M8 17V9 M13 17V5 M18 17v-7",
  trend: "M3 17l6-6 4 4 8-8 M15 7h6v6",
  globe: "M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z M2 12h20 M12 2a15 15 0 0 1 0 20 M12 2a15 15 0 0 0 0 20",
  route: "M6 19a3 3 0 1 0 0-6 3 3 0 0 0 0 6z M18 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6z M9 16h6a4 4 0 0 0 0-8h-2",
  users: "M17 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2 M9.5 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8z M22 21v-2a4 4 0 0 0-3-3.9 M16 3.1a4 4 0 0 1 0 7.8",
  shield: "M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z M9 12l2 2 4-4",
  activity: "M22 12h-4l-3 9L9 3l-3 9H2",
  percent: "M19 5 5 19 M6.5 9a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z M17.5 20a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z",
  user: "M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2 M12 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8z",
  sliders: "M4 21v-7 M4 10V3 M12 21v-9 M12 8V3 M20 21v-5 M20 12V3 M1 14h6 M9 8h6 M17 16h6",
  database: "M12 8c5 0 9-1.3 9-3s-4-3-9-3-9 1.3-9 3 4 3 9 3z M3 5v14c0 1.7 4 3 9 3s9-1.3 9-3V5 M3 12c0 1.7 4 3 9 3s9-1.3 9-3",
  merge: "M6 21V9a9 9 0 0 0 9 9 M6 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6z M18 21a3 3 0 1 0 0-6 3 3 0 0 0 0 6z",
  brain: "M9.5 2a2.5 2.5 0 0 0-2.5 2.5v.6A3 3 0 0 0 4 8a3 3 0 0 0 .5 5.7A3 3 0 0 0 7 19a3 3 0 0 0 5 1V4.5A2.5 2.5 0 0 0 9.5 2z M14.5 2A2.5 2.5 0 0 1 17 4.5v.6A3 3 0 0 1 20 8a3 3 0 0 1-.5 5.7A3 3 0 0 1 17 19a3 3 0 0 1-5 1V4.5A2.5 2.5 0 0 1 14.5 2z",
  megaphone: "M3 11v2a1 1 0 0 0 1 1h2l6 4V6L6 10H4a1 1 0 0 0-1 1z M16 8a5 5 0 0 1 0 8 M19 5a9 9 0 0 1 0 14",
  truck: "M1 3h15v13H1z M16 8h4l3 3v5h-7V8z M5.5 21a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z M18.5 21a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z",
  compass: "M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z M16.2 7.8l-2.1 6.3-6.3 2.1 2.1-6.3z",
  whatsapp: "M3 21l1.6-4.7A8.5 8.5 0 1 1 8 19.3z M9 9.5c.3 2.3 2.2 4.2 4.5 4.5l1-1.2 1.8.9-.3 1.8c-4.2 0-7.8-3.5-7.8-7.8l1.8-.3.9 1.8z",
  home: "M3 11l9-8 9 8v10a1 1 0 0 1-1 1h-5v-7h-6v7H4a1 1 0 0 1-1-1z",
  refresh: "M21 12a9 9 0 1 1-2.6-6.4 M21 3v6h-6",
  sparkles: "M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z M19 17l.8 2.2L22 20l-2.2.8L19 23l-.8-2.2L16 20l2.2-.8z",
};

export function NavIcon({ name, size = 16 }: { name: string; size?: number }) {
  const d = PATHS[name] ?? PATHS.sparkles;
  return (
    <svg className="nav-ico" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {d.split(" M").map((seg, i) => <path key={i} d={(i === 0 ? "" : "M") + seg} />)}
    </svg>
  );
}
