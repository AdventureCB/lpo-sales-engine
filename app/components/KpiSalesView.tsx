"use client";

import { useEffect, useState } from "react";
import Link from "next/link";

/** KPI drill-down: a rep's confirmed sales (by sale date) and deposits placed in a month. Reached from the Rep KPIs sales tile; not in the menu. */
interface Data {
  rep: { id: string; name: string }; month: string;
  confirmed: { id: string; title: string; contact: string | null; valueCents: number; soldAt: string; soldSource: string; wonAt: string; truck: string | null; source: string | null }[];
  deposits: { id: string | null; title: string; contact: string | null; valueCents: number; at: string; stage: string | null; status: string; source: string | null }[];
  totals: { units: number; revenueCents: number; deposits: number };
}
const usd = (c: number) => `$${Math.round(c / 100).toLocaleString()}`;
const day = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString([], { month: "short", day: "numeric", timeZone: "America/Los_Angeles" }) : "—");
const monthLabel = (m: string) => new Date(`${m}-01T12:00:00Z`).toLocaleDateString([], { month: "long", year: "numeric", timeZone: "UTC" });

export function KpiSalesView() {
  const [data, setData] = useState<Data | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    fetch(`/api/admin/kpi/sales?rep=${encodeURIComponent(q.get("rep") ?? "")}&month=${encodeURIComponent(q.get("month") ?? "")}`)
      .then(async (r) => { const d = await r.json(); if (!r.ok) throw new Error(d.error ?? `HTTP ${r.status}`); return d; }).then(setData).catch((e) => setErr(e.message));
  }, []);
  const th: React.CSSProperties = { textAlign: "left", fontSize: 11.5, color: "var(--text-3)", fontWeight: 600, padding: "6px 8px", borderBottom: "1px solid var(--border-soft)" };
  const td: React.CSSProperties = { padding: "7px 8px", borderBottom: "1px solid var(--border-soft)", fontSize: 13.5, verticalAlign: "top" };
  return (
    <div>
      <div className="viewhead" style={{ alignItems: "center", gap: 12 }}>
        <h1>💰 Sales volume{data ? ` · ${data.rep.name}` : ""}</h1>
        <Link href="/kpi" className="btn ghost" style={{ marginLeft: "auto" }}>← Rep KPIs</Link>
      </div>
      {err && <p className="viewsub" style={{ color: "var(--crit)" }}>{err}</p>}
      {!data && !err && <p className="viewsub">Loading…</p>}
      {data && (
        <>
          <p className="viewsub">{monthLabel(data.month)} · <b>{data.totals.units} confirmed</b> · <b>{usd(data.totals.revenueCents)}</b> · {data.totals.deposits} deposits placed. Confirmed sales count on their <b>sale date</b> (the Shopify camper order when we found one), not the day they were marked.</p>
          <div className="card" style={{ padding: "12px 14px", marginBottom: 14 }}>
            <h3 style={{ marginTop: 0 }}>Confirmed · {data.confirmed.length}</h3>
            {data.confirmed.length === 0 ? <div className="viewsub">No confirmed sales this month.</div> : (
              <table style={{ width: "100%", borderCollapse: "collapse" }}>
                <thead><tr><th style={th}>Sold</th><th style={th}>Deal</th><th style={th}>Source</th><th style={th}>Truck</th><th style={{ ...th, textAlign: "right" }}>Value</th><th style={th}>Marked</th></tr></thead>
                <tbody>
                  {data.confirmed.map((d) => (
                    <tr key={d.id}>
                      <td style={td}><b>{day(d.soldAt)}</b> <span style={{ color: "var(--text-3)", fontSize: 11.5 }} title={d.soldSource === "shopify" ? "From the Shopify order" : d.soldSource === "manual" ? "Set by the rep" : "Date marked confirmed"}>{d.soldSource === "shopify" ? "🛍" : d.soldSource === "manual" ? "✎" : ""}</span></td>
                      <td style={td}><Link href={`/crm/deal/${d.id}`} style={{ color: "var(--accent)", fontWeight: 600 }}>{d.title}</Link>{d.contact && d.contact !== d.title ? <div style={{ color: "var(--text-3)", fontSize: 12 }}>{d.contact}</div> : null}</td>
                      <td style={td}>{d.source ?? "—"}</td>
                      <td style={td}>{d.truck ?? "—"}</td>
                      <td style={{ ...td, textAlign: "right", fontVariantNumeric: "tabular-nums" }}>{usd(d.valueCents)}</td>
                      <td style={{ ...td, color: "var(--text-3)" }}>{day(d.wonAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
          <div className="card" style={{ padding: "12px 14px" }}>
            <h3 style={{ marginTop: 0 }}>Deposits placed · {data.deposits.length}</h3>
            <div className="viewsub" style={{ marginTop: -4 }}>Deals that entered Deposit placed / Confirmation scheduled this month, plus commission journeys with a deposit this month.</div>
            {data.deposits.length === 0 ? <div className="viewsub">None this month.</div> : (
              <table style={{ width: "100%", borderCollapse: "collapse" }}>
                <thead><tr><th style={th}>Deposit</th><th style={th}>Deal</th><th style={th}>Now</th><th style={th}>Source</th><th style={{ ...th, textAlign: "right" }}>Value</th></tr></thead>
                <tbody>
                  {data.deposits.map((d, i) => (
                    <tr key={d.id ?? i}>
                      <td style={td}><b>{day(d.at)}</b></td>
                      <td style={td}>{d.id ? <Link href={`/crm/deal/${d.id}`} style={{ color: "var(--accent)", fontWeight: 600 }}>{d.title}</Link> : d.title}</td>
                      <td style={td}>{d.status === "won" ? "✓ confirmed" : d.status === "lost" ? "✗ lost" : d.stage ?? d.status}</td>
                      <td style={td}>{d.source ?? "—"}</td>
                      <td style={{ ...td, textAlign: "right", fontVariantNumeric: "tabular-nums" }}>{d.valueCents ? usd(d.valueCents) : "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </>
      )}
    </div>
  );
}
