"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { createBrowserClient } from "@supabase/ssr";

export default function LoginPage() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [forgot, setForgot] = useState(false);
  const [sent, setSent] = useState(false);
  const router = useRouter();

  // "Forgot password?" — emails a one-time reset link (always says "sent" so
  // the form can't be used to check which addresses have accounts).
  const requestReset = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!email) return setError("Enter your email first.");
    setBusy(true);
    setError(null);
    await fetch("/api/auth/reset", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email }) }).catch(() => null);
    setBusy(false);
    setSent(true);
  };

  const signIn = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const supabase = createBrowserClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!
    );
    const { error } = await supabase.auth.signInWithPassword({ email, password });
    if (error) {
      setError(error.message);
      setBusy(false);
      return;
    }
    router.push("/scoreboard");
    router.refresh();
  };

  return (
    <main style={{ maxWidth: 380, margin: "0 auto", padding: "12vh 24px" }}>
      <div style={{ display: "flex", alignItems: "center", gap: 12, marginBottom: 28 }}>
        <div
          style={{
            width: 32,
            height: 32,
            borderRadius: 8,
            background: "var(--accent)",
            display: "grid",
            placeItems: "center",
            fontSize: 16,
            color: "#fff",
          }}
        >
          <img src="/lp-mark.png" alt="" width={32} height={32} style={{ display: "block" }} />
        </div>
        <div>
          <h1 style={{ fontSize: 17, letterSpacing: "0.06em" }}>LPO SALES ENGINE</h1>
          <small style={{ color: "var(--text-3)" }}>Sign in</small>
        </div>
      </div>
      {forgot ? (
        <form onSubmit={requestReset} className="card" style={{ display: "grid", gap: 12 }}>
          <div style={{ fontSize: 14, fontWeight: 600 }}>Reset your password</div>
          {sent ? (
            <div style={{ fontSize: 13.5, color: "var(--text-2)" }}>
              If <b>{email}</b> has an account, a reset link is on its way (check spam). It works once and expires in 30 minutes.
            </div>
          ) : (
            <>
              <div className="field" style={{ margin: 0 }}>
                <label>Email</label>
                <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" required autoFocus />
              </div>
              {error && <div style={{ color: "var(--crit)", fontSize: 13 }}>{error}</div>}
              <button className="btn primary" style={{ justifyContent: "center" }} disabled={busy}>
                {busy ? "Sending…" : "Email me a reset link"}
              </button>
            </>
          )}
          <button type="button" className="btn ghost" style={{ justifyContent: "center" }} onClick={() => { setForgot(false); setSent(false); setError(null); }}>
            ← Back to sign in
          </button>
        </form>
      ) : (
        <form onSubmit={signIn} className="card" style={{ display: "grid", gap: 12 }}>
          <div className="field" style={{ margin: 0 }}>
            <label>Email</label>
            <input
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              autoComplete="email"
              required
            />
          </div>
          <div className="field" style={{ margin: 0 }}>
            <label>Password</label>
            <input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete="current-password"
              required
            />
          </div>
          {error && <div style={{ color: "var(--crit)", fontSize: 13 }}>{error}</div>}
          <button className="btn primary" style={{ justifyContent: "center" }} disabled={busy}>
            {busy ? "Signing in…" : "Sign in"}
          </button>
          <button type="button" onClick={() => { setForgot(true); setError(null); }} style={{ background: "none", border: 0, color: "var(--accent)", fontSize: 13, cursor: "pointer", justifySelf: "center", padding: 0 }}>
            Forgot password?
          </button>
        </form>
      )}
    </main>
  );
}
