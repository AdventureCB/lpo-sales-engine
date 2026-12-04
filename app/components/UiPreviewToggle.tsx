"use client";

import { useEffect, useState } from "react";

/**
 * Admin-only preview of the new UI skin (app/ui-v2.css, html[data-ui="v2"]).
 * Per browser, like the light/dark toggle; the <head> script applies the
 * saved choice before paint. Reps never see this control, so their UI is
 * unchanged until the skin becomes the default.
 */
export function UiPreviewToggle() {
  const [on, setOn] = useState(false);
  useEffect(() => { setOn(document.documentElement.dataset.ui === "v2"); }, []);
  const toggle = () => {
    const next = !on;
    setOn(next);
    if (next) document.documentElement.dataset.ui = "v2"; else delete document.documentElement.dataset.ui;
    try { localStorage.setItem("ui", next ? "v2" : "v1"); } catch {}
  };
  return (
    <button className="theme-toggle" onClick={toggle} title={on ? "Back to the current UI" : "Preview the new UI (only you see it)"}>
      {on ? "✨ New UI: on" : "✨ New UI: preview"}
    </button>
  );
}
