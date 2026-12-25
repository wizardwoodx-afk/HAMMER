import { useCallback, useEffect, useRef, useState } from "react";

/* ============================================================================
   SESSION MODULE — the thread's scroll pin
   ----------------------------------------------------------------------------
   Stick-to-latest scrolling with an honest escape: while the reader is at the
   live edge the thread follows new content; the moment they scroll up it lets
   go (the jump-to-latest affordance appears); jumping back re-arms the follow.
   One hook owns the state so the pill's visibility and the auto-scroll can
   never disagree.

   The slack is deliberately small: a reader a few lines up is reading, and
   yanking them back on the next token is the bug this guards against.

   Following is not just "on the next turn": the viewport and the content can
   change height with no turn change at all (the pane resizes, the composer
   stack grows, a fold opens, late fonts land). Left unwatched, the thread is
   left straddling a line at the bottom edge and the pin silently drops - the
   reader is pushed off an edge they never left. While pinned, every observed
   size change re-snaps in the same coalesced frame.
   ========================================================================= */

/** How close to the bottom still counts as the live edge. */
export const THREAD_PIN_SLACK_PX = 32;

/** How long after a wheel, touch, key or press a scroll still counts as the reader's. */
const READER_INPUT_MS = 600;

export interface ThreadPin {
  scrollRef: React.RefObject<HTMLDivElement | null>;
  /** the reader is at (or near) the latest content: the thread keeps following */
  pinned: boolean;
  /** wire to the scroll container's onScroll */
  handleScroll: () => void;
  /** jump to the latest content AND re-arm following */
  scrollToLatest: () => void;
}

/**
 * @param followKey anything that changes when new content lands (the turn log);
 *   while pinned, each change scrolls the container back to the bottom.
 */
export function useThreadPin(followKey: unknown): ThreadPin {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [pinned, setPinned] = useState(true);
  /* the event handler reads the ref: a scroll can arrive between renders */
  const pinnedRef = useRef(true);
  const frameRef = useRef(0);
  /* where the thread last stood, to tell the reader moving up from the
     content growing underneath a thread that never moved */
  const lastTopRef = useRef(0);
  const lastHeightRef = useRef(0);
  /* when the reader last touched the scroll themselves (wheel, touch, keys,
     scrollbar). Off-screen turns are measured late, so the thread can shift by
     hundreds of pixels on its own; without this that reads as scrolling up */
  const inputAtRef = useRef(Number.NEGATIVE_INFINITY);

  /* One coalesced scroll per frame: reading scrollHeight forces layout, so a
     stream chunk, a resize and a jump landing together cost one snap. The ref
     guard means a snap queued just before the reader scrolls up is dropped,
     never applied against their will. */
  const followLatest = useCallback(() => {
    if (!pinnedRef.current) return;
    if (frameRef.current) cancelAnimationFrame(frameRef.current);
    frameRef.current = requestAnimationFrame(() => {
      frameRef.current = 0;
      const el = scrollRef.current;
      if (!el || !pinnedRef.current) return;
      el.scrollTop = el.scrollHeight;
      lastTopRef.current = el.scrollTop;
      lastHeightRef.current = el.scrollHeight;
    });
  }, []);

  /* a pending snap must never outlive the view */
  useEffect(() => {
    return () => {
      if (frameRef.current) cancelAnimationFrame(frameRef.current);
      frameRef.current = 0;
    };
  }, []);

  const handleScroll = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
    const next = distance <= THREAD_PIN_SLACK_PX;
    const movedUp = el.scrollTop < lastTopRef.current;
    const sameHeight = el.scrollHeight === lastHeightRef.current;
    const byReader = performance.now() - inputAtRef.current < READER_INPUT_MS;
    lastTopRef.current = el.scrollTop;
    lastHeightRef.current = el.scrollHeight;
    /* only the reader scrolling up lets go; new or late-measured content also
       opens a gap, and that gap is ours to close */
    if (!next && pinnedRef.current && !(movedUp && (byReader || sameHeight))) {
      followLatest();
      return;
    }
    if (next === pinnedRef.current) return;
    pinnedRef.current = next;
    setPinned(next);
  }, [followLatest]);

  const scrollToLatest = useCallback(() => {
    pinnedRef.current = true;
    setPinned(true);
    const el = scrollRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
      lastTopRef.current = el.scrollTop;
      lastHeightRef.current = el.scrollHeight;
    }
  }, []);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const mark = () => {
      inputAtRef.current = performance.now();
    };
    const kinds = ["wheel", "touchmove", "keydown", "pointerdown"] as const;
    for (const kind of kinds) el.addEventListener(kind, mark, { passive: true });
    return () => {
      for (const kind of kinds) el.removeEventListener(kind, mark);
    };
  }, []);

  /* follow the newest content while pinned */
  useEffect(() => {
    if (!pinned) return;
    followLatest();
  }, [followKey, pinned, followLatest]);

  /* the viewport and the content, watched while pinned: a size change that
     does not come through followKey still moves the bottom edge */
  useEffect(() => {
    if (!pinned) return;
    const el = scrollRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => followLatest());
    observer.observe(el);
    /* the in-flow content tracks the whole transcript's height */
    for (const child of Array.from(el.children)) observer.observe(child);
    return () => observer.disconnect();
  }, [pinned, followLatest]);

  return { scrollRef, pinned, handleScroll, scrollToLatest };
}
