import type { Metadata } from "next";
import { Inter, JetBrains_Mono } from "next/font/google";
import "./globals.css";
import "./ui-v2.css";
import { PhoneDock } from "./components/PhoneDock";
import { ActivityTracker } from "./components/ActivityTracker";
import { ErrorReporter } from "./components/ErrorReporter";
import { PageLock } from "./components/PageLock";

export const metadata: Metadata = {
  title: "LPO Sales Engine",
  description: "Lone Peak Overland internal sales tooling",
  icons: { icon: "/lp-mark.png", apple: "/lp-mark.png" },
};

// Fonts for the new UI skin (CSS variables only — the current UI keeps the
// system stack until the skin becomes the default).
const inter = Inter({ subsets: ["latin"], variable: "--font-sans", display: "swap" });
const mono = JetBrains_Mono({ subsets: ["latin"], variable: "--font-mono", display: "swap" });

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" data-theme="dark" data-ui="v2" className={`${inter.variable} ${mono.variable}`}>
      <head>
        {/* Apply the saved theme before paint to avoid a flash of dark. A
            ?theme=light|dark URL param wins (the public booking embed uses it
            to match the website). */}
        <script
          dangerouslySetInnerHTML={{
            __html: `try{var q=new URLSearchParams(location.search).get('theme');var t=(q==='light'||q==='dark')?q:localStorage.getItem('theme');if(t==='light'||t==='dark')document.documentElement.dataset.theme=t;if(localStorage.getItem('ui')==='v1')delete document.documentElement.dataset.ui;}catch(e){}`,
          }}
        />
      </head>
      <body>
        {/* Root-mounted softphone: layouts never remount on navigation, so
            the ring modal, live call, and audio element survive any page
            change. */}
        <PhoneDock />
        {/* Renderless engagement tracker — same root-mount rule as the
            softphone so it survives navigation and sees every route. */}
        <ActivityTracker />
        {/* Renderless crash telemetry — WKWebView has no devtools, so this is
            how rep-side "Application error" screens become debuggable. */}
        <ErrorReporter />
        {/* Cross-window page exclusivity — two windows never edit one page. */}
        <PageLock />
        {children}
      </body>
    </html>
  );
}
