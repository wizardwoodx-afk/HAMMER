"use client";

/* ============================================================================
   SELFIMPULSE — Cheat sheet entry
   ----------------------------------------------------------------------------
   The outside world's handle on the cheat sheet: a window event any surface
   can dispatch to open the manual without prop drilling — a top-bar button,
   a palette action, whatever comes next. The overlay itself (cheat-sheet.tsx)
   owns its open state and its "?" keybinding; this file is only the doorbell.
   The event rides the same selfimpulse:* family as the store's OS_EVENTS and
   the tour system's start-tour event.
   ========================================================================= */

/** The doorbell — dispatched on the window, heard by the overlay. */
export const CHEAT_SHEET_EVENT_NAME = "selfimpulse:open-cheat-sheet";

/** Open the cheat sheet from anywhere in the app. Safe on the server (a
    no-op there) and idempotent while the sheet is already open. */
export function openCheatSheet(): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent(CHEAT_SHEET_EVENT_NAME));
}
