/* ============================================================================
   Cursor-following gaze
   ----------------------------------------------------------------------------
   One pointer listener and one animation loop serve every tracked face on
   screen. Each registered element gets two CSS variables, --gx/--gy in
   [-1, 1]: the unit vector from the face's centre to the cursor, scaled by
   reach (full glance once the cursor is ~420px away, nothing within 6px so
   a face under the pointer doesn't jitter). Positions ease toward their
   targets each frame (lerp 0.16) — the slight lag is what makes eyes feel
   alive rather than glued. Leaving the window re-centres every gaze, and
   reduced motion (media query or the shell's data-motion-mode) parks them
   ahead. The loop stops as soon as every face has settled; the next pointer
   move wakes it.
   ========================================================================= */

interface GazeState {
  x: number;
  y: number;
}

const entries = new Map<HTMLElement, GazeState>();
let pointerX = 0;
let pointerY = 0;
let hasPointer = false;
let frameId = 0;
let listening = false;

function motionReduced(): boolean {
  return (
    window.matchMedia("(prefers-reduced-motion: reduce)").matches ||
    document.documentElement.dataset.motionMode === "reduced"
  );
}

function frame(): void {
  frameId = 0;
  const still = motionReduced();
  let unsettled = false;
  for (const [el, state] of entries) {
    let tx = 0;
    let ty = 0;
    if (hasPointer && !still) {
      const rect = el.getBoundingClientRect();
      const dx = pointerX - (rect.left + rect.width / 2);
      const dy = pointerY - (rect.top + rect.height / 2);
      const distance = Math.hypot(dx, dy);
      if (distance > 6) {
        const reach = Math.min(1, distance / 420);
        tx = (dx / distance) * reach;
        ty = (dy / distance) * reach;
      }
    }
    state.x += (tx - state.x) * 0.16;
    state.y += (ty - state.y) * 0.16;
    if (Math.abs(tx - state.x) > 0.002 || Math.abs(ty - state.y) > 0.002) unsettled = true;
    el.style.setProperty("--gx", state.x.toFixed(3));
    el.style.setProperty("--gy", state.y.toFixed(3));
  }
  if (unsettled && entries.size > 0) kick();
}

function kick(): void {
  if (!frameId && entries.size > 0) frameId = requestAnimationFrame(frame);
}

function onMove(event: PointerEvent): void {
  pointerX = event.clientX;
  pointerY = event.clientY;
  hasPointer = true;
  kick();
}

function onGone(): void {
  hasPointer = false;
  kick();
}

function listen(): void {
  if (listening) return;
  listening = true;
  window.addEventListener("pointermove", onMove, { passive: true });
  document.documentElement.addEventListener("pointerleave", onGone);
  window.addEventListener("blur", onGone);
  window.addEventListener("scroll", kick, { passive: true, capture: true });
}

/**
 * Register an avatar's face span for cursor tracking. Returns the cleanup;
 * call it when the avatar unmounts or its gaze mode changes.
 */
export function trackGaze(el: HTMLElement): () => void {
  entries.set(el, { x: 0, y: 0 });
  listen();
  kick();
  return () => {
    entries.delete(el);
    el.style.removeProperty("--gx");
    el.style.removeProperty("--gy");
    if (entries.size === 0 && frameId) {
      cancelAnimationFrame(frameId);
      frameId = 0;
    }
  };
}
