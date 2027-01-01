"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useAppReducedMotion } from "@/lib/use-app-reduced-motion";

/* ============================================================================
   SELFIMPULSE — Shared hooks (the craft layer)
   Small, dependency-free, obsessively cleaned-up.
   ========================================================================= */

/* ——— useKeyboardShortcut ————————————————————————————————————————
   Binds global hotkeys. Key format: "mod+k", "shift+?", "escape",
   "g+r" style sequences are NOT supported — keep it one combo.
   ----------------------------------------------------------------- */

export interface ShortcutOptions {
  /** ignore when typing in input/textarea/contenteditable */
  ignoreInputs?: boolean;
  enabled?: boolean;
}

function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName.toLowerCase();
  return (
    tag === "input" ||
    tag === "textarea" ||
    tag === "select" ||
    target.isContentEditable
  );
}

export function useKeyboardShortcut(
  combo: string,
  handler: (e: KeyboardEvent) => void,
  options: ShortcutOptions = {}
): void {
  const { ignoreInputs = false, enabled = true } = options;
  /* the listener reads the latest handler through a ref: callers pass inline
     arrows, and depending on `handler` re-bound the global keydown listener
     on every one of their renders (the whole shell re-subscribed 9× a render) */
  const handlerRef = useRef(handler);
  useEffect(() => {
    handlerRef.current = handler;
  });

  useEffect(() => {
    if (!enabled) return;
    const parts = combo.toLowerCase().split("+").filter(Boolean);
    const key = parts[parts.length - 1];
    const needMod =
      parts.includes("mod") || parts.includes("cmd") || parts.includes("meta");
    const needShift = parts.includes("shift");
    const needAlt = parts.includes("alt") || parts.includes("option");

    const onKeyDown = (e: KeyboardEvent) => {
      if (ignoreInputs && isTypingTarget(e.target)) return;
      const modHeld = e.metaKey || e.ctrlKey;
      if (needMod) {
        /* chords require exact modifier parity */
        if (!modHeld) return;
        if (needShift !== e.shiftKey) return;
        if (needAlt !== e.altKey) return;
      } else {
        /* a bare key never fires inside a chord: mod+/ is not "/" */
        if (modHeld) return;
        /* shift is tolerated where the key needs it (e.g. "?") */
        if (needShift && !e.shiftKey) return;
        if (needAlt && !e.altKey) return;
      }
      if (e.key.toLowerCase() !== key) return;
      handlerRef.current(e);
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [combo, ignoreInputs, enabled]);
}

/* ——— useMediaQuery ————————————————————————————————————————————— */

export function useMediaQuery(query: string): boolean {
  /* the first paint already knows the answer: seed from matchMedia instead of
     rendering `false` once and re-rendering after the effect subscribes */
  const [matches, setMatches] = useState(() =>
    typeof window !== "undefined" && typeof window.matchMedia === "function"
      ? window.matchMedia(query).matches
      : false
  );

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const mql = window.matchMedia(query);
    const onChange = () => setMatches(mql.matches);
    onChange();
    mql.addEventListener("change", onChange);
    return () => mql.removeEventListener("change", onChange);
  }, [query]);

  return matches;
}

/* ——— useClipboard —————————————————————————————————————————————— */

export function useClipboard(resetMs = 1600): {
  copied: boolean;
  copy: (text: string) => Promise<boolean>;
} {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const copy = useCallback(
    async (text: string) => {
      try {
        await navigator.clipboard.writeText(text);
        setCopied(true);
        if (timer.current) clearTimeout(timer.current);
        timer.current = setTimeout(() => setCopied(false), resetMs);
        return true;
      } catch {
        return false;
      }
    },
    [resetMs]
  );

  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    []
  );

  return { copied, copy };
}

/* ——— useAutoScroll —————————————————————————————————————————————
   Stick-to-bottom scrolling that yields when the user scrolls up,
   plus an "at bottom" flag for jump-to-latest affordances.
   ----------------------------------------------------------------- */

export function useAutoScroll<T extends HTMLElement = HTMLDivElement>(
  deps: unknown[] = []
): {
  containerRef: React.RefObject<T | null>;
  atBottom: boolean;
  scrollToBottom: (behavior?: ScrollBehavior) => void;
} {
  const containerRef = useRef<T | null>(null);
  const [atBottom, setAtBottom] = useState(true);
  const atBottomRef = useRef(true);

  const scrollToBottom = useCallback((behavior: ScrollBehavior = "smooth") => {
    const el = containerRef.current;
    if (!el) return;
    atBottomRef.current = true;
    setAtBottom(true);
    el.scrollTo({ top: el.scrollHeight, behavior });
  }, []);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const onScroll = () => {
      const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
      const isBottom = distance < 48;
      if (isBottom !== atBottomRef.current) {
        atBottomRef.current = isBottom;
        setAtBottom(isBottom);
      }
    };

    el.addEventListener("scroll", onScroll, { passive: true });
    return () => el.removeEventListener("scroll", onScroll);
  }, []);

  useEffect(() => {
    const el = containerRef.current;
    if (!el || !atBottomRef.current) return;
    el.scrollTop = el.scrollHeight;
    // deps is the caller's own dependency array forwarded by design
    // (the standard "stick to bottom when these change" hook shape);
    // it cannot be a literal here by construction.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);

  return { containerRef, atBottom, scrollToBottom };
}

/* ——— useInterval ——————————————————————————————————————————————— */

export function useInterval(
  callback: () => void,
  delayMs: number | null
): void {
  /* latest callback through a ref: inline arrows from callers no longer
     re-create the interval on every render (a re-render per tick used to
     tear down and restart the timer) */
  const callbackRef = useRef(callback);
  useEffect(() => {
    callbackRef.current = callback;
  });

  useEffect(() => {
    if (delayMs === null) return;
    const id = setInterval(() => callbackRef.current(), delayMs);
    return () => clearInterval(id);
  }, [delayMs]);
}

/* ——— useClock ——————————————————————————————————————————————————— */

export function useClock(intervalMs = 1000): Date {
  const [now, setNow] = useState(() => new Date());
  useInterval(() => setNow(new Date()), intervalMs);
  return now;
}

/* ——— useIsClient ———————————————————————————————————————————————— */

export function useIsClient(): boolean {
  return useSyncExternalStore(
    subscribeNothing,
    () => true,
    () => false
  );
}

const subscribeNothing = () => () => {};

/* ——— useReducedMotionPreference ——————————————————————————————— */

export function useReducedMotionPreference(): boolean {
  /* the app's chosen motion mode wins over the OS setting; see
     lib/use-app-reduced-motion.ts */
  return useAppReducedMotion();
}
