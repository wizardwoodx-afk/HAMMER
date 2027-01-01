/* ============================================================================
   SESSION MODULE · right pane model
   ----------------------------------------------------------------------------
   The pure decisions behind the session's right pane, which is ONE curved
   surface hosting many panes as tabs. Kept out of the component so the rules
   are unit-testable:
     · open   a pane that is absent lands at the right end and takes the front;
              a pane that is already open only takes the front (its order
              never changes under it)
     · close  the closed tab leaves; when it was the frontmost, the tab to its
              right shows, else the one to its left; the last close empties the
              pane (the middle-only layout)
     · focus  only an open pane can take the front
     · toggle the opener buttons' rule: frontmost closes, otherwise open/focus
     · walk   the keyboard's arrow/Home/End movement over the strip
   The pane also has an `open` flag: the below-1024 Sheet can be dismissed
   while its tabs stay, so the next opener shows the same pane again instead
   of starting over. Closing the last tab clears both.
   ========================================================================= */

/** Every pane the right side can host. The id is the tab identity. */
export type RightPaneId =
  | "monitor"
  | "context"
  | "browser"
  | "files"
  | "review"
  | "terminal"
  | "inspector";

/** The + menu's order (the registry order of the surfaces). */
export const RIGHT_PANE_ORDER: readonly RightPaneId[] = [
  "monitor",
  "context",
  "browser",
  "files",
  "review",
  "terminal",
  "inspector",
];

/**
 * Panes that must stay mounted while their tab is open. The terminal owns a
 * live PTY and the xterm scrollback; its unmount cleanup stops the shell, so
 * hiding it is the only switch that keeps the session. Every other pane
 * unmounts when it loses the front and reads its state back on the next mount.
 */
export const KEEP_ALIVE_PANES: ReadonlySet<RightPaneId> = new Set<RightPaneId>([
  "terminal",
]);

export interface RightPaneState {
  /** open tabs, left to right */
  tabs: RightPaneId[];
  /** the frontmost tab; always one of `tabs`, or null when nothing is open */
  active: RightPaneId | null;
  /** the pane is shown; a dismissed Sheet collapses it but keeps its tabs */
  open: boolean;
}

export const EMPTY_RIGHT_PANE: RightPaneState = {
  tabs: [],
  active: null,
  open: false,
};

/** Show an open pane, or open a pane that is absent. The no-op cases return
    the same object so callers can skip a render. */
export function openRightPane(
  state: RightPaneState,
  id: RightPaneId,
): RightPaneState {
  if (state.tabs.includes(id)) {
    if (state.active === id && state.open) return state;
    return { ...state, active: id, open: true };
  }
  return { tabs: [...state.tabs, id], active: id, open: true };
}

/** Bring an already-open pane to the front. A closed pane is not summoned. */
export function focusRightPane(
  state: RightPaneState,
  id: RightPaneId,
): RightPaneState {
  if (!state.tabs.includes(id)) return state;
  if (state.active === id && state.open) return state;
  return { ...state, active: id, open: true };
}

/**
 * Close a tab. Closing the frontmost shows its right neighbor, else its left
 * one; closing a background tab leaves the front alone. The last close
 * returns the empty pane, so the layout goes back to the middle alone.
 */
export function closeRightPane(
  state: RightPaneState,
  id: RightPaneId,
): RightPaneState {
  const index = state.tabs.indexOf(id);
  if (index === -1) return state;
  const tabs = state.tabs.filter((tab) => tab !== id);
  if (tabs.length === 0) return EMPTY_RIGHT_PANE;
  if (state.active !== id) return { ...state, tabs };
  const next = tabs[Math.min(index, tabs.length - 1)]!;
  return { tabs, active: next, open: state.open };
}

/** The opener buttons: the frontmost pane closes, anything else opens or
    takes the front. */
export function toggleRightPane(
  state: RightPaneState,
  id: RightPaneId,
): RightPaneState {
  if (state.open && state.active === id) return closeRightPane(state, id);
  return openRightPane(state, id);
}

/** Hide the pane but keep its tabs (a dismissed Sheet). */
export function collapseRightPane(state: RightPaneState): RightPaneState {
  if (!state.open || state.tabs.length === 0) return state;
  return { ...state, open: false };
}

/**
 * The tab a keyboard walk lands on, or null when the key is not a walk key
 * (or the current tab is gone). ArrowLeft/ArrowRight stop at the ends; Home
 * and End jump. The caller moves focus and selects the result.
 */
export function walkRightPaneTabs(
  tabs: readonly RightPaneId[],
  current: RightPaneId,
  key: string,
): RightPaneId | null {
  const index = tabs.indexOf(current);
  if (index === -1) return null;
  switch (key) {
    case "ArrowLeft":
      return tabs[Math.max(0, index - 1)] ?? null;
    case "ArrowRight":
      return tabs[Math.min(tabs.length - 1, index + 1)] ?? null;
    case "Home":
      return tabs[0] ?? null;
    case "End":
      return tabs[tabs.length - 1] ?? null;
    default:
      return null;
  }
}
