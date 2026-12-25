import type { KeyboardEvent } from "react";

/**
 * Roving-tabindex keyboard support for WAI-ARIA tablists.
 *
 * One tab in the list is in the Tab order (`tabIndex=0`, the selected one);
 * the arrows move between tabs, Home/End jump to the ends, and activation
 * follows focus (the APG automatic-activation pattern). The helper reads the
 * live DOM, so it needs no per-list registry: every tab is a
 * `[role="tab"]` inside the event target's closest `[role="tablist"]`.
 */

const PREV_KEYS = new Set(["ArrowLeft", "ArrowUp"]);
const NEXT_KEYS = new Set(["ArrowRight", "ArrowDown"]);

/**
 * onKeyDown for a `role="tab"` element. Callers keep the tabindex roving
 * (`tabIndex={selected ? 0 : -1}`); this only handles the movement keys.
 */
export function rovingTabKeyDown(event: KeyboardEvent<HTMLElement>): void {
  const { key } = event;
  if (!PREV_KEYS.has(key) && !NEXT_KEYS.has(key) && key !== "Home" && key !== "End") return;

  const current = event.currentTarget;
  const list = current.closest('[role="tablist"]');
  if (!list) return;

  const tabs = Array.from(
    list.querySelectorAll<HTMLElement>(
      '[role="tab"]:not([disabled]):not([aria-disabled="true"])'
    )
  );
  const index = tabs.indexOf(current);
  if (index === -1 || tabs.length === 0) return;

  event.preventDefault();
  let nextIndex: number;
  if (key === "Home") nextIndex = 0;
  else if (key === "End") nextIndex = tabs.length - 1;
  else if (PREV_KEYS.has(key)) nextIndex = (index - 1 + tabs.length) % tabs.length;
  else nextIndex = (index + 1) % tabs.length;

  const next = tabs[nextIndex];
  if (!next) return;
  next.focus();
  /* automatic activation: the tab's own click handler runs its onChange */
  next.click();
}
