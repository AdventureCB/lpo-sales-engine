"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { PLACEHOLDERS } from "@/lib/placeholders";
import { WEB_SIGNAL_LABELS } from "@/lib/web-signal-labels";

interface Step {
  id?: string; delay_hours: number; content_kind: "inline" | "macro" | "prompt"; macro_id: string | null; channel?: "email" | "sms" | null;
  subject: string; body: string; prompt: string; steering: string; conditions: { skip_if_opened_prev?: boolean; only_if_opened_prev?: boolean; auto_send?: boolean };
}
interface Campaign {
  id?: string; name: string; channel: "email" | "sms"; mode: "macro" | "ai"; status: string; shared: boolean; owner_email?: string | null;
  trigger: { type: "manual" | "state"; source?: string | null; min_attempts?: number | null; max_contacts?: number | null; min_contacts?: number | null; has_phone?: "yes" | "no" | null; never_texted_us?: boolean | null; min_days_since_created?: number | null; min_days_since_activity?: number | null; hours_since_first_attempt?: number | null; first_attempt_max_days?: number | null; pipeline?: string | null; web_signal?: string | null; web_within_days?: number | null; web_min_count?: number | null; assignment?: "any" | "assigned" | "unassigned" | null; no_campaign_days?: number | null; no_campaign_channel?: "sms" | "email" | null; no_manual_days?: number | null; no_manual_channel?: "sms" | "email" | "any" | null };
  settings: { window_start?: number; window_end?: number; exit_on_reply?: boolean; stop_on_other_rep?: boolean; pause_on_owner_contact?: boolean; reenroll_after_days?: number; reentry_max?: number; reentry_days?: number; auto_send_ai?: boolean };
  campaign_steps?: Step[];
  stats?: { active: number; completed: number; exited: number };
  stepStats?: Record<string, { sent: number; opened: number; clicked: number; replied: number }>;
}

const blankStep = (): Step => ({ delay_hours: 48, content_kind: "inline", macro_id: null, subject: "", body: "", prompt: "", steering: "", conditions: {} });
const blankCampaign = (): Campaign => ({ name: "", channel: "email", mode: "macro", status: "draft", shared: true, trigger: { type: "manual" }, settings: { window_start: 9, window_end: 17, exit_on_reply: true, stop_on_other_rep: true }, campaign_steps: [blankStep()] });
const delayLabel = (h: number) => (h === 0 ? "immediately" : h % 24 === 0 ? `${h / 24} day${h === 24 ? "" : "s"}` : `${h}h`);

/**
 * 📣 Campaigns — build drip sequences. Macro mode = written steps (any rep);
 * AI mode = per-step prompts (admin only): each email is written per deal.
 * Trigger: manual (enroll from CRM / sprint lists / deal page) or a state
 * rule that auto-enrolls matching open deals every 15 minutes.
 */
export function CampaignsView() {
  const [data, setData] = useState<{ isAdmin: boolean; me: string; campaigns: Campaign[]; macros: { id: string; name: string; subject: string | null; channel: string }[]; sources: string[]; pipelines: string[] } | null>(null);
  const [edit, setEdit] = useState<Campaign | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const load = useCallback(() => {
    fetch("/api/campaigns").then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`)))).then(setData).catch((e) => setMsg(String(e)));
  }, []);
  useEffect(() => { load(); }, [load]);

  const save = async (c: Campaign, statusOverride?: string) => {
    setSaving(true);
    const r = await fetch("/api/campaigns", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...c, status: statusOverride ?? c.status, steps: c.campaign_steps ?? [] }) });
    const j = await r.json().catch(() => ({}));
    setSaving(false);
    if (!r.ok || j.error) { setMsg(`⚠ ${j.error ?? `HTTP ${r.status}`}`); return; }
    setMsg("Saved ✓");
    setTimeout(() => setMsg(null), 3000);
    setEdit(null);
    load();
  };
  const archive = async (c: Campaign) => {
    if (!confirm(`Archive "${c.name}"? Active enrollments will end.`)) return;
    await fetch(`/api/campaigns?id=${c.id}`, { method: "DELETE" });
    load();
  };

  if (!data) return <p className="viewsub">{msg ?? "Loading…"}</p>;

  if (edit) {
    const c = edit;
    const set = (patch: Partial<Campaign>) => setEdit({ ...c, ...patch });
    const steps = c.campaign_steps ?? [];
    const setStep = (i: number, patch: Partial<Step>) => set({ campaign_steps: steps.map((s, j) => (j === i ? { ...s, ...patch } : s)) });
    const move = (i: number, dir: -1 | 1) => { const n = [...steps]; const j = i + dir; if (j < 0 || j >= n.length) return; [n[i], n[j]] = [n[j], n[i]]; set({ campaign_steps: n }); };
    const canAi = data.isAdmin;
    return (
      <div>
        <div className="viewhead" style={{ display: "flex", gap: 12, alignItems: "center" }}>
          <h1>📣 {c.id ? "Edit campaign" : "New campaign"}</h1>
          {msg && <span style={{ fontSize: 13, color: msg.startsWith("⚠") ? "var(--crit)" : "var(--good)" }}>{msg}</span>}
        </div>
        <div className="card" style={{ maxWidth: 820, marginBottom: 14 }}>
          <div className="panel-h">Basics</div>
          <div style={{ display: "grid", gap: 10, gridTemplateColumns: "2fr 1fr 1fr" }}>
            <div className="field"><label>Name</label><input className="vmsel" value={c.name} onChange={(e) => set({ name: e.target.value })} placeholder="e.g. Saved build, no contact" /></div>
            <div className="field"><label>Mode</label>
              <select className="vmsel" value={c.mode} onChange={(e) => set({ mode: e.target.value as any })}>
                <option value="macro">Written steps</option>
                {canAi && <option value="ai">AI prompts (admin)</option>}
              </select>
            </div>
            <div className="field"><label>Channel</label>
              <select className="vmsel" value={c.channel} onChange={(e) => set({ channel: e.target.value as any })}>
                <option value="email">Email</option>
                <option value="sms">Text message</option>
              </select>
            </div>
          </div>
          <label style={{ display: "inline-flex", gap: 6, alignItems: "center", fontSize: 13.5, marginTop: 8 }}>
            <input type="checkbox" checked={c.shared} onChange={(e) => set({ shared: e.target.checked })} /> Shared with the whole team (they can enroll deals into it)
          </label>
        </div>

        <div className="card" style={{ maxWidth: 820, marginBottom: 14 }}>
          <div className="panel-h">Who gets enrolled</div>
          <div style={{ display: "flex", gap: 8, marginBottom: 10 }}>
            {[["manual", "Manually (CRM / sprint list / deal page)"], ["state", "Automatically when a deal matches"]].map(([v, l]) => (
              <button key={v} className={`btn ${c.trigger.type === v ? "primary" : "ghost"}`} style={{ padding: "5px 12px", fontSize: 13 }} onClick={() => set({ trigger: { ...c.trigger, type: v as any } })}>{l}</button>
            ))}
          </div>
          {c.trigger.type === "state" && (
            <div style={{ display: "grid", gap: 10, gridTemplateColumns: "repeat(auto-fit, minmax(170px, 1fr))" }}>
              <div className="field"><label>Deal source</label>
                <select className="vmsel" value={c.trigger.source ?? ""} onChange={(e) => set({ trigger: { ...c.trigger, source: e.target.value || null } })}>
                  <option value="">Any source</option>
                  {data.sources.map((s) => <option key={s} value={s}>{s}</option>)}
                </select>
              </div>
              <div className="field"><label>Pipeline</label>
                <select className="vmsel" value={c.trigger.pipeline ?? ""} onChange={(e) => set({ trigger: { ...c.trigger, pipeline: e.target.value || null } })}>
                  <option value="">Any pipeline</option>
                  {data.pipelines.map((p) => <option key={p} value={p}>{p}</option>)}
                </select>
              </div>
              <div className="field"><label>Min call attempts</label><input className="vmsel" type="number" min={0} value={c.trigger.min_attempts ?? ""} onChange={(e) => set({ trigger: { ...c.trigger, min_attempts: e.target.value === "" ? null : Number(e.target.value) } })} placeholder="any" /></div>
              <div className="field"><label>Min conversations</label><input className="vmsel" type="number" min={0} value={c.trigger.min_contacts ?? ""} onChange={(e) => set({ trigger: { ...c.trigger, min_contacts: e.target.value === "" ? null : Number(e.target.value) } })} placeholder="any" /></div>
              <div className="field"><label>Max conversations</label><input className="vmsel" type="number" min={0} value={c.trigger.max_contacts ?? ""} onChange={(e) => set({ trigger: { ...c.trigger, max_contacts: e.target.value === "" ? null : Number(e.target.value) } })} placeholder="any" /></div>
              <div className="field" title="Enroll a deal once its FIRST outbound call attempt is at least this many hours in the past (e.g. 48 = two days after the rep first dialed). Leave blank to ignore when they were first called.">
                <label>Hours after first call attempt</label>
                <input className="vmsel" type="number" min={0} step={1} value={c.trigger.hours_since_first_attempt ?? ""} onChange={(e) => set({ trigger: { ...c.trigger, hours_since_first_attempt: e.target.value === "" ? null : Number(e.target.value) } })} placeholder="off" />
              </div>
              {c.trigger.hours_since_first_attempt != null && (
                <div className="field" title="Safety window so a new campaign doesn't sweep up every lead ever called: only deals first called within this many days past the delay qualify. 0 = no limit.">
                  <label>…but first called within (days)</label>
                  <input className="vmsel" type="number" min={0} value={c.trigger.first_attempt_max_days ?? ""} onChange={(e) => set({ trigger: { ...c.trigger, first_attempt_max_days: e.target.value === "" ? null : Number(e.target.value) } })} placeholder="14" />
                </div>
              )}
              <div className="field"><label>Deal at least (days old)</label><input className="vmsel" type="number" min={0} value={c.trigger.min_days_since_created ?? ""} onChange={(e) => set({ trigger: { ...c.trigger, min_days_since_created: e.target.value === "" ? null : Number(e.target.value) } })} placeholder="any" /></div>
              <div className="field">
                <label>Website signal</label>
                <select className="vmsel" value={c.trigger.web_signal ?? ""} onChange={(e) => set({ trigger: { ...c.trigger, web_signal: e.target.value || null } })}>
                  <option value="">any / none required</option>
                  {Object.entries(WEB_SIGNAL_LABELS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
                </select>
              </div>
              {c.trigger.web_signal && (
                <>
                  <div className="field"><label>…within (days)</label><input className="vmsel" type="number" min={1} value={c.trigger.web_within_days ?? 7} onChange={(e) => set({ trigger: { ...c.trigger, web_within_days: Math.max(1, Number(e.target.value) || 7) } })} /></div>
                  <div className="field"><label>…at least (visits)</label><input className="vmsel" type="number" min={1} value={c.trigger.web_min_count ?? 1} onChange={(e) => set({ trigger: { ...c.trigger, web_min_count: Math.max(1, Number(e.target.value) || 1) } })} /></div>
                </>
              )}
              {c.channel === "email" && (
                <div className="field">
                  <label>Has a phone number</label>
                  <select className="vmsel" value={c.trigger.has_phone ?? "any"} onChange={(e) => set({ trigger: { ...c.trigger, has_phone: e.target.value === "any" ? null : (e.target.value as any) } })}>
                    <option value="any">Either</option>
                    <option value="yes">Yes</option>
                    <option value="no">No (email-only leads)</option>
                  </select>
                </div>
              )}
              <div className="field">
                <label>Texted us before</label>
                <label style={{ display: "inline-flex", gap: 6, alignItems: "center", fontSize: 13.5, marginTop: 4 }} title="Leaves out anyone who has ever sent us a text — on any of their numbers, to any rep's line">
                  <input type="checkbox" checked={!!c.trigger.never_texted_us} onChange={(e) => set({ trigger: { ...c.trigger, never_texted_us: e.target.checked || null } })} />
                  Skip anyone who has ever texted us
                </label>
              </div>
              <div className="field">
                <label>Assigned to a rep</label>
                <select className="vmsel" value={c.trigger.assignment ?? "any"} onChange={(e) => set({ trigger: { ...c.trigger, assignment: e.target.value === "any" ? null : (e.target.value as any) } })}>
                  <option value="any">Either</option>
                  <option value="assigned">Yes: owned or checked out to a rep</option>
                  <option value="unassigned">No: unassigned pool, not checked out</option>
                </select>
              </div>
              <div className="field">
                <label>No campaign {(c.trigger.no_campaign_channel ?? "sms") === "sms" ? "text" : "email"} received for (days)</label>
                <div style={{ display: "flex", gap: 6 }}>
                  <input className="vmsel" type="number" min={1} style={{ width: 80 }} value={c.trigger.no_campaign_days ?? ""} placeholder="any" onChange={(e) => set({ trigger: { ...c.trigger, no_campaign_days: e.target.value === "" ? null : Math.max(1, Number(e.target.value)) } })} />
                  <select className="vmsel" value={c.trigger.no_campaign_channel ?? "sms"} onChange={(e) => set({ trigger: { ...c.trigger, no_campaign_channel: e.target.value as any } })}>
                    <option value="sms">texts</option>
                    <option value="email">emails</option>
                  </select>
                </div>
              </div>
              <div className="field">
                <label>No rep {({ sms: "text", email: "email", any: "text or email" } as const)[c.trigger.no_manual_channel ?? "any"]} sent for (days)</label>
                <div style={{ display: "flex", gap: 6 }}>
                  <input className="vmsel" type="number" min={1} style={{ width: 80 }} value={c.trigger.no_manual_days ?? ""} placeholder="any" onChange={(e) => set({ trigger: { ...c.trigger, no_manual_days: e.target.value === "" ? null : Math.max(1, Number(e.target.value)) } })} />
                  <select className="vmsel" value={c.trigger.no_manual_channel ?? "any"} onChange={(e) => set({ trigger: { ...c.trigger, no_manual_channel: e.target.value as any } })}>
                    <option value="any">texts or emails</option>
                    <option value="sms">texts</option>
                    <option value="email">emails</option>
                  </select>
                </div>
              </div>
              <div className="field"><label>Quiet for (days, no activity)</label><input className="vmsel" type="number" min={0} value={c.trigger.min_days_since_activity ?? ""} onChange={(e) => set({ trigger: { ...c.trigger, min_days_since_activity: e.target.value === "" ? null : Number(e.target.value) } })} placeholder="any" /></div>
            </div>
          )}
          <div className="viewsub" style={{ fontSize: 12.5 }}>
            Always enforced: open deals only · {c.channel === "sms" ? "has a usable phone · sender has a texting number · not DNC, STOP or declined texts" : "has an email · sender has Gmail connected · not DNC / unsubscribed"} · sender = deal owner, or the rep it's checked out to · one active {c.channel === "sms" ? "text" : "email"} campaign per deal · may enter {c.settings.reentry_max ?? 1}× per {c.settings.reentry_days ?? c.settings.reenroll_after_days ?? 60} days. The auto-enroll conditions are checked only at entry; once enrolled, only the stop/wait rules below apply before each step.
          </div>
        </div>

        <div className="card" style={{ maxWidth: 820, marginBottom: 14 }}>
          <div className="panel-h">Rules</div>
          <div style={{ display: "flex", gap: 14, flexWrap: "wrap", alignItems: "flex-end" }}>
            <div className="field"><label>Send window (customer local)</label>
              <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
                <input className="vmsel" type="number" min={0} max={23} style={{ width: 70 }} value={c.settings.window_start ?? 9} onChange={(e) => set({ settings: { ...c.settings, window_start: Number(e.target.value) } })} />
                <span>to</span>
                <input className="vmsel" type="number" min={1} max={24} style={{ width: 70 }} value={c.settings.window_end ?? 17} onChange={(e) => set({ settings: { ...c.settings, window_end: Number(e.target.value) } })} />
                <span style={{ fontSize: 12.5, color: "var(--text-3)" }}>o'clock</span>
              </div>
            </div>
            <span style={{ display: "inline-flex", gap: 6, alignItems: "center", fontSize: 13.5 }} title="Re-entry gate: how often the same deal may enter this campaign">
              May enter
              <input className="vmsel" type="number" min={1} max={10} style={{ width: 56 }} value={c.settings.reentry_max ?? 1} onChange={(e) => set({ settings: { ...c.settings, reentry_max: Math.max(1, Number(e.target.value) || 1) } })} />
              time(s) within
              <input className="vmsel" type="number" min={1} max={365} style={{ width: 64 }} value={c.settings.reentry_days ?? c.settings.reenroll_after_days ?? 60} onChange={(e) => set({ settings: { ...c.settings, reentry_days: Math.max(1, Number(e.target.value) || 30) } })} />
              days
            </span>
            <label style={{ display: "inline-flex", gap: 6, alignItems: "center", fontSize: 13.5 }}><input type="checkbox" checked={c.settings.exit_on_reply ?? true} onChange={(e) => set({ settings: { ...c.settings, exit_on_reply: e.target.checked } })} /> Stop when the customer replies</label>
            <label style={{ display: "inline-flex", gap: 6, alignItems: "center", fontSize: 13.5 }}><input type="checkbox" checked={c.settings.stop_on_other_rep ?? true} onChange={(e) => set({ settings: { ...c.settings, stop_on_other_rep: e.target.checked } })} /> Stop if another rep contacts them</label>
            <label style={{ display: "inline-flex", gap: 6, alignItems: "center", fontSize: 13.5 }} title="Checked right before every step sends, not just at entry"><input type="checkbox" checked={c.settings.pause_on_owner_contact ?? true} onChange={(e) => set({ settings: { ...c.settings, pause_on_owner_contact: e.target.checked } })} /> Wait 24h after the owner messages them by hand</label>
            {canAi && c.mode === "ai" && (
              <label style={{ display: "inline-flex", gap: 6, alignItems: "center", fontSize: 13.5, color: c.settings.auto_send_ai ? "var(--accent)" : undefined }} title="Default for every AI step in this campaign; each step can override below. Written steps always send without approval.">
                <input type="checkbox" checked={!!c.settings.auto_send_ai} onChange={(e) => set({ settings: { ...c.settings, auto_send_ai: e.target.checked || undefined } })} /> ⚡ Send AI steps without Outbox approval
              </label>
            )}
          </div>
          <div className="viewsub" style={{ fontSize: 12.5 }}>Fixed for every campaign: max 2 emails and 2 texts per contact per week · the owner's own manual email or text delays the next step by 24h · a Klaviyo-heavy day (2+ opens) delays an email 12h · texts only go to contacts who haven't texted STOP · AI-written messages wait for approval in the Outbox; written steps send on schedule · weekdays only, at the hour the buyer usually opens.</div>
        </div>

        <div className="card" style={{ maxWidth: 820, marginBottom: 14 }}>
          <div className="panel-h">Steps</div>
          {steps.map((s, i) => (
            <div key={i} style={{ borderTop: i ? "1px solid var(--border-soft)" : undefined, paddingTop: i ? 12 : 0, marginTop: i ? 12 : 0 }}>
              <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap", marginBottom: 8 }}>
                <b>Step {i + 1}</b>
                <span style={{ fontSize: 13, color: "var(--text-3)" }}>send</span>
                <input className="vmsel" type="number" min={0} step={1} style={{ width: 70 }} value={Math.round(s.delay_hours / 24 * 10) / 10} onChange={(e) => setStep(i, { delay_hours: Math.round(Number(e.target.value) * 24) })} />
                <span style={{ fontSize: 13, color: "var(--text-3)" }}>days after {i === 0 ? "enrollment" : `step ${i}`} ({delayLabel(s.delay_hours)})</span>
                <select className="vmsel" style={{ width: "auto" }} value={s.channel ?? ""} onChange={(e) => setStep(i, { channel: (e.target.value || null) as any })} title="Send this step as a text or an email. Default = the campaign's channel.">
                  <option value="">{c.channel === "sms" ? "💬 text (campaign default)" : "✉️ email (campaign default)"}</option>
                  <option value="sms">💬 text</option>
                  <option value="email">✉️ email</option>
                </select>
                <select className="vmsel" style={{ width: "auto" }} value={s.content_kind} onChange={(e) => setStep(i, { content_kind: e.target.value as any })}>
                  <option value="inline">Write it here</option>
                  <option value="macro">Use a macro</option>
                  {canAi && c.mode === "ai" && <option value="prompt">AI prompt</option>}
                </select>
                <span style={{ marginLeft: "auto", display: "flex", gap: 4 }}>
                  <button className="btn ghost" style={{ padding: "2px 8px" }} onClick={() => move(i, -1)} disabled={i === 0}>↑</button>
                  <button className="btn ghost" style={{ padding: "2px 8px" }} onClick={() => move(i, 1)} disabled={i === steps.length - 1}>↓</button>
                  <button className="btn ghost" style={{ padding: "2px 8px", color: "var(--crit)" }} onClick={() => set({ campaign_steps: steps.filter((_, j) => j !== i) })}>✕</button>
                </span>
              </div>
              {s.content_kind === "inline" && (
                <div style={{ display: "grid", gap: 6 }}>
                  {(s.channel ?? c.channel) === "email" && <input className="vmsel" style={{ width: "100%" }} placeholder="Subject" value={s.subject} onChange={(e) => setStep(i, { subject: e.target.value })} />}
                  <textarea className="vmsel" style={{ width: "100%", minHeight: (s.channel ?? c.channel) === "sms" ? 80 : 140, resize: "vertical", fontFamily: "inherit", lineHeight: 1.45 }} placeholder={(s.channel ?? c.channel) === "sms" ? "Write the text as the rep would (under 320 characters, plain URLs only)…" : "Write the email as the rep would…"} value={s.body} onChange={(e) => setStep(i, { body: e.target.value })} />
                  {(s.channel ?? c.channel) === "sms" && <div style={{ fontSize: 12, color: s.body.length > 320 ? "var(--crit)" : "var(--text-3)" }}>{s.body.length} / 320 characters</div>}
                  <div style={{ fontSize: 12, color: "var(--text-3)" }}>Placeholders: {PLACEHOLDERS.map((p) => <code key={p.token} style={{ marginRight: 6 }}>{p.token}</code>)}</div>
                </div>
              )}
              {s.content_kind === "macro" && (
                <select className="vmsel" style={{ width: "100%" }} value={s.macro_id ?? ""} onChange={(e) => setStep(i, { macro_id: e.target.value || null })}>
                  <option value="">Pick an email macro…</option>
                  {data.macros.filter((m) => m.channel === "any" || m.channel === (s.channel ?? c.channel)).map((m) => <option key={m.id} value={m.id}>{m.name}{m.subject ? ` — ${m.subject}` : ""}</option>)}
                </select>
              )}
              {s.content_kind === "prompt" && (
                <div style={{ display: "grid", gap: 6 }}>
                  <textarea className="vmsel" style={{ width: "100%", minHeight: 90, resize: "vertical", fontFamily: "inherit" }} placeholder="What this email should accomplish, roughly — the AI writes it per deal from everything it knows about them." value={s.prompt} onChange={(e) => setStep(i, { prompt: e.target.value })} />
                  <input className="vmsel" style={{ width: "100%" }} placeholder="Steering (optional): tone, length, must-mention, never-say…" value={s.steering} onChange={(e) => setStep(i, { steering: e.target.value })} />
                  <div style={{ display: "flex", gap: 8, alignItems: "center", fontSize: 12.5, flexWrap: "wrap" }}>
                    <span style={{ color: "var(--text-3)" }}>Approval:</span>
                    <select className="vmsel" style={{ width: "auto" }} value={s.conditions.auto_send === true ? "auto" : s.conditions.auto_send === false ? "review" : "inherit"}
                      onChange={(e) => setStep(i, { conditions: { ...s.conditions, auto_send: e.target.value === "auto" ? true : e.target.value === "review" ? false : undefined } })}>
                      <option value="inherit">Campaign default ({c.settings.auto_send_ai ? "send without approval" : "wait in the Outbox"})</option>
                      <option value="auto">⚡ Send without approval</option>
                      <option value="review">Wait for approval in the Outbox</option>
                    </select>
                    {(s.conditions.auto_send ?? c.settings.auto_send_ai) ? <span style={{ color: "var(--accent)" }}>This step's AI drafts send on schedule — nobody reads them first.</span> : <span style={{ color: "var(--text-3)" }}>Drafts wait in the Outbox for the owner or an admin.</span>}
                  </div>
                  <div style={{ fontSize: 12, color: "var(--text-3)" }}>Written per deal from the profile, calls, notes and signals, in the rep's voice, with the no-AI-tells style rules enforced. Written steps always send on schedule without approval.</div>
                  <PromptPreview prompt={s.prompt} steering={s.steering} campaignName={c.name} stepPosition={i} stepCount={steps.length} channel={s.channel ?? c.channel} campaignId={c.id} trigger={c.trigger} settings={c.settings} />
                </div>
              )}
              {i > 0 && (
                <div style={{ display: "flex", gap: 14, marginTop: 6, fontSize: 12.5 }}>
                  <label style={{ display: "inline-flex", gap: 5, alignItems: "center" }}><input type="checkbox" checked={!!s.conditions.skip_if_opened_prev} onChange={(e) => setStep(i, { conditions: { ...s.conditions, skip_if_opened_prev: e.target.checked || undefined, only_if_opened_prev: e.target.checked ? undefined : s.conditions.only_if_opened_prev } })} /> Skip if they opened step {i}</label>
                  <label style={{ display: "inline-flex", gap: 5, alignItems: "center" }}><input type="checkbox" checked={!!s.conditions.only_if_opened_prev} onChange={(e) => setStep(i, { conditions: { ...s.conditions, only_if_opened_prev: e.target.checked || undefined, skip_if_opened_prev: e.target.checked ? undefined : s.conditions.skip_if_opened_prev } })} /> Only if they opened step {i}</label>
                </div>
              )}
            </div>
          ))}
          <button className="btn ghost" style={{ marginTop: 12, padding: "6px 12px" }} onClick={() => set({ campaign_steps: [...steps, blankStep()] })}>+ Add step</button>
        </div>

        <div style={{ display: "flex", gap: 10, alignItems: "center", marginBottom: 24 }}>
          <button className="btn primary" disabled={saving || !c.name.trim()} onClick={() => save(c)}>Save{c.status === "active" ? " (stays active)" : " as draft"}</button>
          {c.status !== "active" && <button className="btn" disabled={saving || !c.name.trim() || steps.length === 0} onClick={() => save(c, "active")}>Save & activate</button>}
          {c.status === "active" && <button className="btn ghost" disabled={saving} onClick={() => save(c, "paused")}>Pause</button>}
          <button className="btn ghost" onClick={() => setEdit(null)}>Cancel</button>
        </div>
      </div>
    );
  }

  const triggerSummary = (c: Campaign) => {
    const t = c.trigger;
    if (t.type !== "state") return "manual enrollment";
    const bits = [t.source ? `source ${t.source}` : "any source", t.pipeline ? `pipeline ${t.pipeline}` : null, t.min_attempts != null ? `≥${t.min_attempts} attempts` : null, t.min_contacts != null ? `≥${t.min_contacts} convos` : null, t.has_phone === "yes" ? "has phone" : t.has_phone === "no" ? "no phone" : null, t.never_texted_us ? "never texted us" : null, t.max_contacts != null ? `≤${t.max_contacts} convos` : null, t.min_days_since_created != null ? `≥${t.min_days_since_created}d old` : null, t.hours_since_first_attempt != null ? `${t.hours_since_first_attempt}h after first call${(t.first_attempt_max_days ?? 14) > 0 ? ` (within ${t.first_attempt_max_days ?? 14}d)` : ""}` : null, t.min_days_since_activity != null ? `quiet ${t.min_days_since_activity}d` : null, t.assignment === "assigned" ? "assigned to a rep" : t.assignment === "unassigned" ? "unassigned pool" : null, t.no_manual_days ? `no rep ${({ sms: "text", email: "email", any: "text/email" } as any)[t.no_manual_channel ?? "any"]} in ${t.no_manual_days}d` : null, t.no_campaign_days ? `no campaign ${(t.no_campaign_channel ?? "sms") === "sms" ? "text" : "email"} in ${t.no_campaign_days}d` : null, t.web_signal ? `${(WEB_SIGNAL_LABELS as any)[t.web_signal] ?? t.web_signal} ${t.web_min_count && t.web_min_count > 1 ? `${t.web_min_count}× ` : ""}in ${t.web_within_days ?? 7}d` : null].filter(Boolean);
    return `auto: ${bits.join(" · ")}`;
  };

  return (
    <div>
      <div className="viewhead" style={{ display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap" }}>
        <h1>📣 Campaigns</h1>
        <button className="btn primary" style={{ padding: "6px 14px" }} onClick={() => setEdit(blankCampaign())}>+ New campaign</button>
        <Link href="/outbox" className="btn ghost" style={{ padding: "6px 12px", fontSize: 13 }}>📬 Outbox</Link>
        {msg && <span style={{ fontSize: 13, color: msg.startsWith("⚠") ? "var(--crit)" : "var(--good)" }}>{msg}</span>}
      </div>
      <p className="viewsub">Drip sequences sent from the deal owner's own Gmail, one approved email at a time. Written steps are open to every rep; AI-prompt campaigns are admin-built.</p>
      {data.campaigns.length === 0 && <div className="viewsub">No campaigns yet.</div>}
      {data.campaigns.map((c) => (
        <div key={c.id} className="card" style={{ padding: "12px 14px", marginBottom: 10, display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap" }}>
          <div style={{ minWidth: 0, flex: 1 }}>
            <div style={{ display: "flex", gap: 8, alignItems: "baseline", flexWrap: "wrap" }}>
              <b style={{ fontSize: 15 }}>{c.name}</b>
              <span className="chip stage" style={{ fontSize: 11.5, color: c.status === "active" ? "var(--good)" : c.status === "paused" ? "var(--warn, #d99a2b)" : "var(--text-3)" }}>{c.status}</span>
              <span style={{ fontSize: 12, color: "var(--text-3)" }}>{c.mode === "ai" ? "AI" : "written"} · {c.campaign_steps?.length ?? 0} step{(c.campaign_steps?.length ?? 0) === 1 ? "" : "s"} · {triggerSummary(c)}{c.shared ? "" : " · private"}</span>
            </div>
            <div style={{ fontSize: 12.5, color: "var(--text-2)", marginTop: 2 }}>
              {c.stats?.active ?? 0} active · {c.stats?.completed ?? 0} completed · {c.stats?.exited ?? 0} exited{c.owner_email ? ` · by ${c.owner_email.split("@")[0]}` : ""}
            </div>
            {Object.keys(c.stepStats ?? {}).length > 0 && (
              <div style={{ display: "flex", gap: 12, flexWrap: "wrap", marginTop: 4, fontSize: 12, color: "var(--text-3)", fontVariantNumeric: "tabular-nums" }}>
                {Object.entries(c.stepStats ?? {}).sort(([a], [b]) => Number(a) - Number(b)).map(([pos, st]) => {
                  const pct = (n: number) => (st.sent ? `${Math.round((n / st.sent) * 100)}%` : "—");
                  return <span key={pos} title={`${st.opened} opened · ${st.clicked} clicked · ${st.replied} replied`}>S{Number(pos) + 1}: {st.sent} sent · {pct(st.opened)} open · {pct(st.clicked)} click · {st.replied} repl{st.replied === 1 ? "y" : "ies"}</span>;
                })}
              </div>
            )}
          </div>
          {(data.isAdmin || c.owner_email === data.me) && (
            <>
              <button className="btn ghost" style={{ padding: "5px 12px", fontSize: 13 }} onClick={() => setEdit({ ...c, campaign_steps: (c.campaign_steps ?? []).map((s) => ({ ...s, subject: s.subject ?? "", body: s.body ?? "", prompt: s.prompt ?? "", steering: s.steering ?? "", conditions: s.conditions ?? {} })) })}>Edit</button>
              {c.status === "active" ? <button className="btn ghost" style={{ padding: "5px 12px", fontSize: 13 }} onClick={() => save({ ...c, campaign_steps: c.campaign_steps }, "paused")}>Pause</button> : <button className="btn ghost" style={{ padding: "5px 12px", fontSize: 13 }} onClick={() => save({ ...c, campaign_steps: c.campaign_steps }, "active")} disabled={!(c.campaign_steps?.length)}>Activate</button>}
              <button className="btn ghost" style={{ padding: "5px 12px", fontSize: 13, color: "var(--crit)" }} onClick={() => archive(c)}>Archive</button>
            </>
          )}
        </div>
      ))}
    </div>
  );
}

/** Admin: try a step prompt on a real deal before activating (nothing saved or sent). */
function PromptPreview({ prompt, steering, campaignName, stepPosition, stepCount, channel, campaignId, trigger, settings }: { prompt: string; steering: string; campaignName: string; stepPosition: number; stepCount: number; channel: "email" | "sms"; campaignId?: string; trigger?: any; settings?: any }) {
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<{ id: string; title: string; sender?: string }[]>([]);
  // Only people this campaign would auto-enroll right now (uses the builder's current trigger).
  const [onlyAudience, setOnlyAudience] = useState(trigger?.type === "state");
  const [audience, setAudience] = useState<{ total: number; deals: { id: string; title: string; sender: string }[] } | null>(null);
  const [audLoading, setAudLoading] = useState(false);
  const audKey = JSON.stringify({ channel, trigger, settings });
  const [audFor, setAudFor] = useState<string | null>(null);
  const filterAud = (list: { id: string; title: string; sender: string }[], text: string) => {
    const t = text.trim().toLowerCase();
    return (t ? list.filter((d) => d.title.toLowerCase().includes(t)) : list).slice(0, 8);
  };
  // Fetch the audience ONCE per trigger version; typing filters locally.
  const loadAudience = async (text = "") => {
    if (audience && audFor === audKey) { setHits(filterAud(audience.deals, text)); return; }
    setAudLoading(true);
    const r = await fetch("/api/campaigns/candidates", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ campaignId, channel, trigger, settings }) }).catch(() => null);
    const j = r && r.ok ? await r.json() : { total: 0, deals: [] };
    setAudLoading(false);
    setAudience(j);
    setAudFor(audKey);
    setHits(filterAud(j.deals, text));
  };
  const [deal, setDeal] = useState<{ id: string; title: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [out, setOut] = useState<{ from: string; subject: string; body: string; rationale: string; warnings: string[] } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const search = async (text: string) => {
    setQ(text);
    if (onlyAudience) { await loadAudience(text); return; }
    if (text.trim().length < 2) { setHits([]); return; }
    const r = await fetch(`/api/crm/deals?q=${encodeURIComponent(text)}&status=open`).catch(() => null);
    const j = r && r.ok ? await r.json() : { deals: [] };
    setHits((j.deals ?? []).slice(0, 6).map((d: any) => ({ id: d.id, title: d.title })));
  };
  const run = async () => {
    if (!deal || !prompt.trim()) return;
    setBusy(true); setErr(null); setOut(null);
    const r = await fetch("/api/campaigns/preview", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ dealId: deal.id, prompt, steering, campaignName, stepPosition, stepCount, channel }) });
    const j = await r.json().catch(() => ({}));
    setBusy(false);
    if (!r.ok || j.error) setErr(j.error ?? `HTTP ${r.status}`); else setOut(j);
  };
  return (
    <div style={{ marginTop: 8, borderTop: "1px dashed var(--border-soft)", paddingTop: 8 }}>
      <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
        <span style={{ fontSize: 12.5, color: "var(--text-3)" }}>🧪 Test on a deal:</span>
        {trigger?.type === "state" && (
          <label style={{ display: "inline-flex", gap: 5, alignItems: "center", fontSize: 12.5, color: "var(--text-2)" }} title="Pick from the deals this campaign's auto-enroll would enroll right now">
            <input type="checkbox" checked={onlyAudience} onChange={(e) => { setOnlyAudience(e.target.checked); setHits([]); setAudience(null); if (e.target.checked) void loadAudience(q); }} />
            only people it would enroll{onlyAudience ? (audLoading ? " (finding…)" : audience ? ` (${audience.total})` : "") : ""}
          </label>
        )}
        {deal ? (
          <span className="chip stage" style={{ display: "inline-flex", gap: 6, alignItems: "center" }}>{deal.title}<button onClick={() => { setDeal(null); setOut(null); }} style={{ background: "none", border: 0, color: "inherit", cursor: "pointer" }}>✕</button></span>
        ) : (
          <span style={{ position: "relative" }}>
            <input className="vmsel" style={{ width: 240 }} placeholder={onlyAudience ? "pick from the audience…" : "search a deal…"} value={q} onFocus={() => { if (onlyAudience && !audience) void loadAudience(q); }} onChange={(e) => void search(e.target.value)} />
            {hits.length > 0 && (
              <div className="dropdown-menu" style={{ left: 0, top: "calc(100% + 4px)", width: 320, padding: 4 }}>
                {hits.map((h) => <button key={h.id} className="btn ghost" style={{ display: "block", width: "100%", textAlign: "left", padding: "5px 8px", fontSize: 13 }} onClick={() => { setDeal(h); setHits([]); setQ(""); }}>{h.title}{h.sender && <span style={{ color: "var(--text-3)", fontSize: 11.5 }}> · from {h.sender.split("@")[0]}</span>}</button>)}
              </div>
            )}
          </span>
        )}
        <button className="btn ghost" style={{ padding: "4px 12px", fontSize: 12.5 }} disabled={!deal || !prompt.trim() || busy} onClick={run}>{busy ? "Writing…" : "Generate preview"}</button>
        {err && <span style={{ fontSize: 12.5, color: "var(--crit)" }}>{err}</span>}
      </div>
      {out && (
        <div style={{ marginTop: 8, background: "var(--surface-2)", borderRadius: 10, padding: "10px 12px", fontSize: 13.5, maxWidth: 640 }}>
          <div style={{ fontSize: 12, color: "var(--text-3)", marginBottom: 4 }}>from {out.from}{out.warnings?.length ? ` · ⚠ ${out.warnings.join("; ")}` : " · passes style rules"}</div>
          {out.subject && <div style={{ fontWeight: 650, marginBottom: 6 }}>{out.subject}</div>}
          <div style={{ whiteSpace: "pre-wrap", lineHeight: 1.45 }}>{out.body}</div>
          <div style={{ color: "var(--text-3)", marginTop: 8, fontSize: 12.5 }}>🧠 {out.rationale}</div>
        </div>
      )}
    </div>
  );
}
