/** The app's own motion setting, read at the moment something wants to move. */
export function motionIsReduced(): boolean {
  if (typeof document === "undefined") return true;
  return document.documentElement.getAttribute("data-motion-mode") === "reduced";
}

/** Real springs written out as CSS curves, so the compositor can play them.
    The same two are `--spring-settle` and `--spring-pop` in materials.css. */
export function spring(name: "settle" | "pop"): string {
  const value = getComputedStyle(document.documentElement).getPropertyValue(`--spring-${name}`).trim();
  return value || "cubic-bezier(0.22, 1, 0.36, 1)";
}
