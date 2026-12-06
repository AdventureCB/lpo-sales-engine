"use client";

import { useEffect, useState } from "react";

/** My Profile: paste your Gorgias API key so inbox replies go out under your name. Stored in Vault, never shown again. */
export function GorgiasKeyCard() {
  const [state, setState] = useState<{ connected: boolean; agent?: { name: string | null; email: string } | null; stale?: boolean } | null>(null);
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const load = () => fetch("/api/me/gorgias-key").then((r) => (r.ok ? r.json() : null)).then((d) => d && setState(d)).catch(() => {});
  useEffect(() => { void load(); }, []);
  const save = async () => {
    setBusy(true); setErr(null);
    const r = await fetch("/api/me/gorgias-key", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ key }) }).then((x) => x.json()).catch(() => ({ error: "network" }));
    setBusy(false);
    if (r.error) return setErr(r.error);
    setKey(""); setState({ connected: true, agent: r.agent });
  };
  const remove = async () => { setBusy(true); await fetch("/api/me/gorgias-key", { method: "DELETE" }); setBusy(false); setState({ connected: false }); };
  return (
    <div className="card" style={{ marginTop: 16 }}>
      <h3 style={{ marginTop: 0 }}>🎧 Gorgias (team@ inbox)</h3>
      <p className="viewsub" style={{ marginTop: 4 }}>
        Replies you send from the Inbox go out through Gorgias from team@. With your own API key they show as <b>you</b> in Gorgias and count toward your activity; without it they go out under the shared account.
      </p>
      {state?.connected ? (
        <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
          <span style={{ color: "var(--good)", fontWeight: 600 }}>✓ Connected{state.agent ? ` as ${state.agent.name ?? state.agent.email}` : ""}</span>
          {state.stale && <span style={{ color: "var(--warn)", fontSize: 12.5 }}>Key no longer works — paste a new one</span>}
          <button className="btn ghost" disabled={busy} onClick={remove}>Remove</button>
        </div>
      ) : null}
      {(!state?.connected || state?.stale) && (
        <div style={{ display: "flex", gap: 8, marginTop: 8, alignItems: "center", flexWrap: "wrap" }}>
          <input className="vmsel" type="password" placeholder="Paste your Gorgias API key" value={key} onChange={(e) => setKey(e.target.value)} style={{ flex: 1, minWidth: 260 }} autoComplete="off" />
          <button className="btn primary" disabled={busy || key.trim().length < 20} onClick={save}>{busy ? "Checking…" : "Connect"}</button>
        </div>
      )}
      {err && <div style={{ color: "var(--crit)", fontSize: 13, marginTop: 6 }}>{err}</div>}
      <div style={{ fontSize: 12.5, color: "var(--text-3)", marginTop: 8 }}>
        Get the key in Gorgias: your avatar → <b>Settings → REST API → Create API key</b>. It must be created while logged in as <b>your</b> Gorgias user (same email as here).
      </div>
    </div>
  );
}
