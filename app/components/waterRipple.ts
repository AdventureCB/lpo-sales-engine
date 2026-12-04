/**
 * "Dragged through water" hover effect for the v2 skin. As the pointer moves
 * across an element, small rings are dropped along its path; each expands,
 * drifts a little against the direction of travel (a wake) and fades. Rings
 * are DOM spans on a layer behind the content, so text never moves.
 * No-op outside the v2 skin or with reduced motion.
 */
const last = new WeakMap<HTMLElement, { x: number; y: number; t: number }>();
const MAX_RINGS = 14;

export function waterRipple(e: React.MouseEvent<HTMLElement>) {
  if (typeof document === "undefined" || document.documentElement.dataset.ui !== "v2") return;
  if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
  const el = e.currentTarget;
  const b = el.getBoundingClientRect();
  const x = e.clientX - b.left, y = e.clientY - b.top, t = performance.now();
  const prev = last.get(el);
  // Drop a ring every ~12px of travel (and never more than ~1 per 40ms).
  if (prev && (Math.hypot(x - prev.x, y - prev.y) < 12 || t - prev.t < 40)) return;
  const dx = prev ? x - prev.x : 0, dy = prev ? y - prev.y : 0;
  last.set(el, { x, y, t });
  if (el.querySelectorAll(".ripple-ring").length >= MAX_RINGS) return;
  const speed = Math.min(1, Math.hypot(dx, dy) / 40); // faster drag → bigger, bolder rings
  const ring = document.createElement("span");
  ring.className = "ripple-ring";
  ring.style.left = `${x}px`;
  ring.style.top = `${y}px`;
  ring.style.setProperty("--wx", `${-dx * 0.8}px`);   // wake drifts back along the path
  ring.style.setProperty("--wy", `${-dy * 0.8}px`);
  ring.style.setProperty("--rs", `${6 + speed * 8}`); // final scale
  ring.style.setProperty("--ro", `${0.35 + speed * 0.3}`); // starting opacity
  el.appendChild(ring);
  ring.addEventListener("animationend", () => ring.remove(), { once: true });
}
