"use client";

import { Suspense, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";

/** Set a new password from the one-time link in the reset email. */
function ResetForm() {
  const params = useSearchParams();
  const router = useRouter();
  const token = params.get("token") ?? "";
  const [pw, setPw] = useState("");
  const [pw2, setPw2] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (pw.length < 8) return setError("Use at least 8 characters.");
    if (pw !== pw2) return setError("The two passwords don't match.");
    setBusy(true);
    const r = await fetch("/api/auth/reset", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ token, password: pw }) });
    const d = await r.json().catch(() => ({}));
    setBusy(false);
    if (!r.ok) return setError(d.error ?? "That link didn't work — request a new one.");
    setDone(true);
    setTimeout(() => router.push("/login"), 1800);
  };

  if (!token) {
    return <div className="card" style={{ fontSize: 14 }}>This link is missing its code. Go back to <a href="/login" style={{ color: "var(--accent)" }}>sign in</a> and use “Forgot password?” again.</div>;
  }
  if (done) return <div className="card" style={{ fontSize: 14 }}>✓ Password updated — taking you to sign in…</div>;
  return (
    <form onSubmit={submit} className="card" style={{ display: "grid", gap: 12 }}>
      <div className="field" style={{ margin: 0 }}>
        <label>New password</label>
        <input type="password" value={pw} onChange={(e) => setPw(e.target.value)} autoComplete="new-password" minLength={8} required autoFocus />
      </div>
      <div className="field" style={{ margin: 0 }}>
        <label>Again</label>
        <input type="password" value={pw2} onChange={(e) => setPw2(e.target.value)} autoComplete="new-password" minLength={8} required />
      </div>
      {error && <div style={{ color: "var(--crit)", fontSize: 13 }}>{error}</div>}
      <button className="btn primary" style={{ justifyContent: "center" }} disabled={busy}>{busy ? "Saving…" : "Set new password"}</button>
      <div style={{ fontSize: 12, color: "var(--text-3)" }}>Links work once and expire after 30 minutes.</div>
    </form>
  );
}

export default function ResetPasswordPage() {
  return (
    <main style={{ maxWidth: 380, margin: "0 auto", padding: "12vh 24px" }}>
      <div style={{ display: "flex", alignItems: "center", gap: 12, marginBottom: 28 }}>
        <div style={{ width: 32, height: 32, borderRadius: 8, background: "#1c1f24", display: "grid", placeItems: "center", overflow: "hidden" }}><img src="/lp-mark.png" alt="" width={32} height={32} style={{ display: "block" }} /></div>
        <div>
          <h1 style={{ fontSize: 17, letterSpacing: "0.06em" }}>LPO SALES ENGINE</h1>
          <small style={{ color: "var(--text-3)" }}>Choose a new password</small>
        </div>
      </div>
      <Suspense fallback={null}>
        <ResetForm />
      </Suspense>
    </main>
  );
}
