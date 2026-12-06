"use client";

import { useEffect, useRef, useState } from "react";
import { createBrowserClient } from "@supabase/ssr";
import type { RealtimeChannel, SupabaseClient } from "@supabase/supabase-js";

/**
 * Texts doorbell (12/5): one Realtime socket per tab, subscribed to the
 * private 'texts' topic. The database pings it on every sms_messages /
 * sms_scheduled change (migration 00201); listeners refetch through the
 * normal API routes. Nothing is READ over the socket — the payload is just
 * which conversation changed.
 *
 * Status is "live" only while the channel is joined; every consumer keeps a
 * slow fallback poll so a dropped socket degrades to "a little later", never
 * to "missed". A synthetic ping fires on (re)join and when a hidden tab comes
 * back, so anything that happened while we weren't listening is picked up.
 */
export interface TextsPing { phone: string | null; dir: "incoming" | "outgoing" | "scheduled" | "sync" | null; status?: string | null }
type Listener = (p: TextsPing) => void;

let client: SupabaseClient | null = null;
let channel: RealtimeChannel | null = null;
let live = false;
const listeners = new Set<Listener>();
const statusSubs = new Set<(live: boolean) => void>();

function setLive(v: boolean) {
  if (live === v) return;
  live = v;
  statusSubs.forEach((fn) => fn(v));
}
function emit(p: TextsPing) {
  listeners.forEach((fn) => { try { fn(p); } catch {} });
}

async function connect() {
  if (channel || typeof window === "undefined") return;
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL, key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !key) return;
  client = client ?? createBrowserClient(url, key);
  // Private channels authorize with the user's JWT (the realtime.messages policy
  // lets the authenticated role receive on 'texts').
  const { data } = await client.auth.getSession();
  if (!data.session) return; // logged-out tab (login page): stay on polling
  await client.realtime.setAuth(data.session.access_token);
  channel = client
    .channel("texts", { config: { private: true } })
    .on("broadcast", { event: "sms" }, ({ payload }) => emit({ phone: (payload?.phone as string) ?? null, dir: (payload?.dir as TextsPing["dir"]) ?? null, status: (payload?.status as string) ?? null }))
    .subscribe((status) => {
      const joined = status === "SUBSCRIBED";
      if (joined && !live) emit({ phone: null, dir: "sync" }); // (re)joined: catch up
      setLive(joined);
    });
  document.addEventListener("visibilitychange", () => { if (!document.hidden) emit({ phone: null, dir: "sync" }); });
}

/** Subscribe to pings. Connects lazily on the first subscriber; the socket stays up for the tab's life. */
export function subscribeTextsLive(fn: Listener): () => void {
  listeners.add(fn);
  void connect();
  return () => { listeners.delete(fn); };
}
export function subscribeTextsLiveStatus(fn: (live: boolean) => void): () => void {
  statusSubs.add(fn);
  fn(live);
  return () => { statusSubs.delete(fn); };
}

/** React hook: `onPing` runs for every doorbell ring; returns whether the socket is live (so callers can slow their fallback poll). */
export function useTextsLive(onPing: Listener): boolean {
  const [isLive, setIsLive] = useState(live);
  const ref = useRef(onPing);
  ref.current = onPing;
  useEffect(() => {
    const a = subscribeTextsLive((p) => ref.current(p));
    const b = subscribeTextsLiveStatus(setIsLive);
    return () => { a(); b(); };
  }, []);
  return isLive;
}
