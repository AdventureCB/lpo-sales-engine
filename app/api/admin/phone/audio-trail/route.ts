import { NextRequest, NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase";
import { getSessionUser } from "@/lib/auth";
import { isAuthorizedCron } from "@/lib/cron";
import { env, envOptional } from "@/lib/env";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Audio trail for one call (admin / cron bearer): pulls the Telnyx dual-channel
 * recording for the call's session and runs Deepgram with word timestamps, so
 * we can see per channel WHEN speech happened — e.g. whether the far end went
 * quiet mid-sentence (audio lost) or finished a prompt and waited (screener).
 *   GET ?id=<call_events.id>
 */
async function allowed(req: Request) {
  if (isAuthorizedCron(req)) return true;
  const u = await getSessionUser();
  return !!u && u.role === "admin";
}

/** Pull + transcribe one session's recording; returns per-channel timing or an error string. */
async function analyse(session: string) {
  const rres = await fetch(`https://api.telnyx.com/v2/recordings?filter[call_session_id]=${encodeURIComponent(session)}&page[size]=10`, { headers: { Authorization: `Bearer ${env("TELNYX_API_KEY")}` } });
  const rjson = await rres.json().catch(() => ({}));
  if (!rres.ok) return { error: `telnyx recordings ${rres.status}` };
  const recs: any[] = rjson.data ?? [];
  const rec = recs.find((r) => r.download_urls?.mp3 || r.download_urls?.wav) ?? null;
  if (!rec) return { error: "no recording" };
  const url: string = rec.download_urls.mp3 ?? rec.download_urls.wav;
  const audio = await fetch(url);
  if (!audio.ok) return { error: `download ${audio.status}` };
  const dgKey = envOptional("DEEPGRAM_API_KEY");
  if (!dgKey) return { error: "no deepgram key" };
  const dres = await fetch("https://api.deepgram.com/v1/listen?model=nova-2&multichannel=true&punctuate=true&utterances=true&utt_split=0.6", { method: "POST", headers: { Authorization: `Token ${dgKey}`, "Content-Type": rec.download_urls.mp3 ? "audio/mpeg" : "audio/wav" }, body: await audio.arrayBuffer() });
  const dj = await dres.json().catch(() => ({}));
  if (!dres.ok) return { error: `deepgram ${dres.status}` };
  const utts = ((dj.results?.utterances ?? []) as any[]).map((u) => ({ channel: u.channel, speaker: u.channel === 0 ? "rep" : "contact", start: Math.round(u.start * 10) / 10, end: Math.round(u.end * 10) / 10, text: String(u.transcript ?? "").trim() })).filter((u) => u.text).sort((a, b) => a.start - b.start);
  const audioDur = Number(dj.metadata?.duration ?? 0) || (rec.duration_millis ? rec.duration_millis / 1000 : 0);
  const contact = utts.filter((u) => u.channel === 1);
  let maxGap = 0;
  for (let i = 1; i < contact.length; i++) maxGap = Math.max(maxGap, contact[i].start - contact[i - 1].end);
  const lastEnd = contact.length ? Math.max(...contact.map((x) => x.end)) : 0;
  return {
    recording: { duration_s: audioDur, started_at: rec.recording_started_at ?? null, ended_at: rec.recording_ended_at ?? null, channels: rec.channels },
    rep: { utterances: utts.filter((u) => u.channel === 0).length, speechSeconds: Math.round(utts.filter((u) => u.channel === 0).reduce((a, x) => a + (x.end - x.start), 0) * 10) / 10 },
    contact: { utterances: contact.length, firstSpeechAt: contact[0]?.start ?? null, lastSpeechEnd: contact.length ? lastEnd : null, speechSeconds: Math.round(contact.reduce((a, x) => a + (x.end - x.start), 0) * 10) / 10, maxGapS: Math.round(maxGap * 10) / 10, tailSilenceS: Math.round((audioDur - lastEnd) * 10) / 10 },
    timeline: utts,
  };
}

export async function GET(req: NextRequest) {
  if (!(await allowed(req))) return NextResponse.json({ error: "admin only" }, { status: 403 });
  const db = supabaseAdmin();
  // Batch: ?recent=N → the last N answered outbound calls with a recording, summarised (far-end gaps / tail silence).
  const recent = Number(req.nextUrl.searchParams.get("recent") ?? 0);
  if (recent > 0) {
    const { data: calls, error: qErr } = await db.from("call_events").select("id, quo_call_id, started_at, duration_s, classification, disposition, rep_id, crm_deal_id").eq("direction", "outgoing").not("answered_at", "is", null).like("quo_call_id", "tx:%").order("started_at", { ascending: false }).limit(Math.min(recent, 60));
    if (qErr) return NextResponse.json({ error: qErr.message }, { status: 500 });
    const [{ data: reps }, { data: deals }] = await Promise.all([
      db.from("reps").select("id, name"),
      db.from("crm_deals").select("id, title").in("id", [...new Set((calls ?? []).map((c) => c.crm_deal_id).filter(Boolean))] as string[]),
    ]);
    const repName = new Map((reps ?? []).map((r) => [r.id, r.name])), dealTitle = new Map((deals ?? []).map((d) => [d.id, d.title]));
    const out: any[] = [];
    for (const c of calls ?? []) {
      const a = await analyse(String(c.quo_call_id).replace(/^tx:/, ""));
      out.push({ id: c.id, at: c.started_at, rep: repName.get(c.rep_id) ?? null, deal: dealTitle.get(c.crm_deal_id) ?? null, callS: c.duration_s, classification: c.classification, disposition: c.disposition, ...("error" in a ? { error: a.error } : { recS: a.recording.duration_s, contact: a.contact, repSpeech: a.rep.speechSeconds, words: a.timeline.filter((u: any) => u.channel === 1).map((u: any) => `${u.start}-${u.end} ${u.text.slice(0, 50)}`) }) });
    }
    return NextResponse.json({ calls: out });
  }
  const id = req.nextUrl.searchParams.get("id");
  if (!id) return NextResponse.json({ error: "id required" }, { status: 400 });
  const { data: ce } = await db.from("call_events").select("id, quo_call_id, direction, started_at, answered_at, completed_at, duration_s, classification, raw").eq("id", id).maybeSingle();
  if (!ce) return NextResponse.json({ error: "not found" }, { status: 404 });
  const session = String(ce.quo_call_id ?? "").replace(/^tx:/, "");
  if (!session) return NextResponse.json({ error: "no telnyx session on this call" }, { status: 400 });

  // Recordings for the session (Telnyx keeps them ~30 days; the URL itself is short-lived).
  const rres = await fetch(`https://api.telnyx.com/v2/recordings?filter[call_session_id]=${encodeURIComponent(session)}&page[size]=10`, { headers: { Authorization: `Bearer ${env("TELNYX_API_KEY")}` } });
  const rjson = await rres.json().catch(() => ({}));
  if (!rres.ok) return NextResponse.json({ error: `telnyx recordings ${rres.status}`, detail: rjson }, { status: 502 });
  const recs: any[] = rjson.data ?? [];
  const rec = recs.find((r) => r.download_urls?.mp3 || r.download_urls?.wav) ?? null;
  if (!rec) return NextResponse.json({ call: ce, recordings: recs.length, error: "no downloadable recording" });
  const url: string = rec.download_urls.mp3 ?? rec.download_urls.wav;
  const audio = await fetch(url);
  if (!audio.ok) return NextResponse.json({ error: `recording download ${audio.status}` }, { status: 502 });
  const buf = await audio.arrayBuffer();

  const dgKey = envOptional("DEEPGRAM_API_KEY");
  if (!dgKey) return NextResponse.json({ error: "DEEPGRAM_API_KEY not configured", recording: { duration_s: rec.duration_millis ? rec.duration_millis / 1000 : null, channels: rec.channels } });
  const dres = await fetch("https://api.deepgram.com/v1/listen?model=nova-2&multichannel=true&punctuate=true&utterances=true&utt_split=0.6", {
    method: "POST", headers: { Authorization: `Token ${dgKey}`, "Content-Type": rec.download_urls.mp3 ? "audio/mpeg" : "audio/wav" }, body: buf,
  });
  const dj = await dres.json().catch(() => ({}));
  if (!dres.ok) return NextResponse.json({ error: `deepgram ${dres.status}`, detail: dj }, { status: 502 });
  const utts = ((dj.results?.utterances ?? []) as any[]).map((u) => ({ channel: u.channel, speaker: u.channel === 0 ? "rep" : "contact", start: Math.round(u.start * 10) / 10, end: Math.round(u.end * 10) / 10, text: String(u.transcript ?? "").trim() })).filter((u) => u.text).sort((a, b) => a.start - b.start);
  const audioDur = Number(dj.metadata?.duration ?? 0);
  const byChan = (c: number) => utts.filter((u) => u.channel === c);
  const summary = (c: number) => { const xs = byChan(c); return { utterances: xs.length, firstSpeechAt: xs[0]?.start ?? null, lastSpeechEnd: xs.length ? Math.max(...xs.map((x) => x.end)) : null, speechSeconds: Math.round(xs.reduce((a, x) => a + (x.end - x.start), 0) * 10) / 10 }; };
  return NextResponse.json({
    call: { id: ce.id, direction: ce.direction, started_at: ce.started_at, answered_at: ce.answered_at, completed_at: ce.completed_at, duration_s: ce.duration_s, classification: ce.classification },
    recording: { duration_s: audioDur || (rec.duration_millis ? rec.duration_millis / 1000 : null), channels: rec.channels, recordingType: rec.recording_type ?? null, started_at: rec.recording_started_at ?? null, ended_at: rec.recording_ended_at ?? null, source: rec.source ?? null, status: rec.status ?? null },
    allRecordings: recs.map((r) => ({ id: r.id, started_at: r.recording_started_at, ended_at: r.recording_ended_at, duration_ms: r.duration_millis, channels: r.channels, source: r.source, status: r.status })),
    rep: summary(0), contact: summary(1),
    timeline: utts,
    read: (() => {
      const c = summary(1);
      if (!c.utterances) return "no far-end speech detected on the recording";
      const tail = audioDur ? Math.round((audioDur - (c.lastSpeechEnd ?? 0)) * 10) / 10 : null;
      return `far end last spoke at ${c.lastSpeechEnd}s of a ${audioDur}s recording${tail != null ? ` → ${tail}s of far-end silence before hangup` : ""}`;
    })(),
  });
}
