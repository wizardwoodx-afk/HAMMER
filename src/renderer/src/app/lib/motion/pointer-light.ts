/* ============================================================================
   POINTER LIGHT: one light, many edges
   ----------------------------------------------------------------------------
   The pointer carries a light across a grid of cards. Every card near it
   catches it on the rim facing the pointer, so a row of cards reads as objects
   standing under one lamp. Written as two custom properties per near card;
   the drawing is `.si-near` in materials.css.
   ========================================================================= */
import { motionIsReduced } from "./reduced";

const REACH = 280;

export function installPointerLight(): () => void {
  let frame = 0;
  let x = 0;
  let y = 0;
  let over: Element | null = null;
  let near = new Set<HTMLElement>();

  const draw = () => {
    frame = 0;
    const group = motionIsReduced() ? null : over?.closest(".si-cascade");
    const next = new Set<HTMLElement>();
    if (group) {
      for (const card of group.querySelectorAll<HTMLElement>(".panel-surface")) {
        const r = card.getBoundingClientRect();
        const dx = Math.max(r.left - x, 0, x - r.right);
        const dy = Math.max(r.top - y, 0, y - r.bottom);
        if (Math.hypot(dx, dy) > REACH) continue;
        card.style.setProperty("--lx", `${Math.round(x - r.left)}px`);
        card.style.setProperty("--ly", `${Math.round(y - r.top)}px`);
        card.classList.add("si-near");
        next.add(card);
      }
    }
    for (const card of near) if (!next.has(card)) card.classList.remove("si-near");
    near = next;
  };
  const onMove = (event: PointerEvent) => {
    if (event.pointerType === "touch") return;
    x = event.clientX;
    y = event.clientY;
    over = event.target instanceof Element ? event.target : null;
    if (over?.closest(".si-cascade") || near.size) frame ||= requestAnimationFrame(draw);
  };
  const onLeave = () => {
    over = null;
    frame ||= requestAnimationFrame(draw);
  };
  addEventListener("pointermove", onMove, { passive: true });
  document.documentElement.addEventListener("pointerleave", onLeave);
  return () => {
    cancelAnimationFrame(frame);
    removeEventListener("pointermove", onMove);
    document.documentElement.removeEventListener("pointerleave", onLeave);
    for (const card of near) card.classList.remove("si-near");
  };
}
