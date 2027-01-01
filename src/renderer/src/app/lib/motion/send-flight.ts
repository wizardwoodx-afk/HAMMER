/* ============================================================================
   SEND: the words leave the box and become the message
   ----------------------------------------------------------------------------
   The composer calls `launchMessage` as it sends. When the thread draws that
   message, `landMessage` carries it from where it was typed to its bubble. A
   message nobody just typed (history, another window) never flies.
   ========================================================================= */
import { motionIsReduced, spring } from "./reduced";

const FLIGHT_MS = 460;
/** Opening a new chat takes longer than adding to an open one. */
const WAIT_MS = 2500;

let launched: { text: string; from: DOMRect; at: number } | null = null;

export function launchMessage(text: string, field: HTMLElement | null): void {
  if (!field || motionIsReduced()) return;
  launched = { text: text.trim(), from: field.getBoundingClientRect(), at: performance.now() };
}

export function isLaunched(text: string): boolean {
  return launched !== null && launched.text === text.trim() && performance.now() - launched.at < WAIT_MS;
}

/** Fly the bubble in. Call from a layout effect; returns the way to stop. */
export function landMessage(bubble: HTMLElement, text: string): (() => void) | undefined {
  if (!isLaunched(text)) return undefined;
  const { from } = launched!;
  launched = null;
  bubble.style.opacity = "0";
  let copy: HTMLElement | null = null;
  let frame = 0;
  const end = () => {
    cancelAnimationFrame(frame);
    clearTimeout(limit);
    copy?.remove();
    copy = null;
    bubble.style.removeProperty("opacity");
  };
  /* whatever happens to the animation, the real message shows */
  const limit = setTimeout(end, FLIGHT_MS + 400);
  /* the thread scrolls to its new end on the next frame: measure after that */
  frame = requestAnimationFrame(() => {
    frame = requestAnimationFrame(() => {
      const to = bubble.getBoundingClientRect();
      if (to.width === 0 || to.bottom < 0 || to.top > innerHeight) return end();
      const look = getComputedStyle(bubble);
      const inner = parseFloat(look.paddingLeft) || 0;
      copy = bubble.cloneNode(true) as HTMLElement;
      copy.setAttribute("aria-hidden", "true");
      Object.assign(copy.style, {
        position: "fixed",
        left: `${to.x}px`,
        top: `${to.y}px`,
        width: `${to.width}px`,
        maxWidth: "none",
        height: `${to.height}px`,
        margin: "0",
        opacity: "1",
        zIndex: "55",
        pointerEvents: "none",
        overflow: "hidden",
      });
      document.body.append(copy);
      const x = from.left - to.left - inner;
      const y = Math.min(from.top, innerHeight - 80) - to.top;
      copy.animate([{ backgroundColor: "transparent" }, { backgroundColor: look.backgroundColor }], {
        duration: FLIGHT_MS * 0.55,
        easing: "ease-out",
        fill: "backwards",
      });
      /* across a little faster than up, so the path bends */
      copy.animate([{ translate: `${x}px 0` }, { translate: "0 0" }], {
        duration: FLIGHT_MS * 0.86,
        easing: spring("settle"),
        composite: "add",
      });
      copy
        .animate([{ transform: `translateY(${y}px)` }, { transform: "none" }], {
          duration: FLIGHT_MS,
          easing: spring("settle"),
          fill: "forwards",
        })
        .finished.then(end, end);
    });
  });
  return end;
}
