"use client";

import { useEffect, useState } from "react";

/**
 * Admin-only UI switch. The new skin (html[data-ui="v2"]) is the default for
 * everyone since 12/4; this lets an admin drop back to the classic UI on their
 * own browser (localStorage ui=v1, applied before paint). When the next skin
 * iteration starts, this same control becomes its preview switch.
 */
export function UiPreviewToggle() {
  const [classic, setClassic] = useState(false);
  useEffect(() => { setClassic(document.documentElement.dataset.ui !== "v2"); }, []);
  const toggle = () => {
    const next = !classic;
    setClassic(next);
    if (next) delete document.documentElement.dataset.ui; else document.documentElement.dataset.ui = "v2";
    try { localStorage.setItem("ui", next ? "v1" : "v2"); } catch {}
  };
  return (
    <button className="theme-toggle" onClick={toggle} title={classic ? "Back to the new UI" : "Temporarily view the classic UI (only you)"}>
      {classic ? "✨ New UI" : "↩ Classic UI"}
    </button>
  );
}
