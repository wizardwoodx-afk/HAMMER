import { describe, expect, it } from "vitest";
import {
  EMPTY_RIGHT_PANE,
  KEEP_ALIVE_PANES,
  RIGHT_PANE_ORDER,
  closeRightPane,
  collapseRightPane,
  focusRightPane,
  openRightPane,
  toggleRightPane,
  walkRightPaneTabs,
  type RightPaneState,
} from "./right-pane-model";

/** open panes in order, folded from the model's own operations */
function opened(...ids: Parameters<typeof openRightPane>[1][]): RightPaneState {
  return ids.reduce(openRightPane, EMPTY_RIGHT_PANE);
}

describe("right pane model", () => {
  it("opens panes at the right end, in request order, fronting the newest", () => {
    const state = opened("monitor", "browser", "files");
    expect(state.tabs).toEqual(["monitor", "browser", "files"]);
    expect(state.active).toBe("files");
    expect(state.open).toBe(true);
  });

  it("opening an open pane focuses it without reordering", () => {
    const state = openRightPane(opened("monitor", "browser", "files"), "monitor");
    expect(state.tabs).toEqual(["monitor", "browser", "files"]);
    expect(state.active).toBe("monitor");
  });

  it("keeps the state object when nothing changes", () => {
    const state = opened("monitor");
    expect(openRightPane(state, "monitor")).toBe(state);
    expect(focusRightPane(state, "monitor")).toBe(state);
    expect(closeRightPane(state, "browser")).toBe(state);
    const collapsed = collapseRightPane(state);
    expect(collapsed.open).toBe(false);
    expect(collapseRightPane(collapsed)).toBe(collapsed);
  });

  it("does not mutate the input", () => {
    const state = opened("monitor", "browser");
    const snapshot = { ...state, tabs: [...state.tabs] };
    openRightPane(state, "files");
    closeRightPane(state, "browser");
    toggleRightPane(state, "monitor");
    expect(state).toEqual(snapshot);
  });

  it("focuses only open panes", () => {
    const state = opened("monitor", "browser");
    expect(focusRightPane(state, "terminal")).toBe(state);
    expect(focusRightPane(state, "monitor").active).toBe("monitor");
  });

  it("closing a background tab keeps the front", () => {
    const state = closeRightPane(opened("monitor", "browser", "files"), "monitor");
    expect(state.tabs).toEqual(["browser", "files"]);
    expect(state.active).toBe("files");
  });

  it("closing the front shows its right neighbor, else its left one", () => {
    const middle = closeRightPane(opened("monitor", "browser", "files"), "browser");
    expect(middle.tabs).toEqual(["monitor", "files"]);
    expect(middle.active).toBe("files");

    const last = closeRightPane(opened("monitor", "browser", "files"), "files");
    expect(last.tabs).toEqual(["monitor", "browser"]);
    expect(last.active).toBe("browser");

    const only = closeRightPane(opened("browser"), "browser");
    expect(only).toEqual(EMPTY_RIGHT_PANE);
  });

  it("keeps the open flag through a close that leaves tabs", () => {
    const state = closeRightPane(opened("monitor", "browser"), "browser");
    expect(state.open).toBe(true);
  });

  it("toggles the frontmost closed, anything else open or focused", () => {
    const state = opened("monitor", "browser");
    expect(toggleRightPane(state, "browser").tabs).toEqual(["monitor"]);
    expect(toggleRightPane(state, "monitor").active).toBe("monitor");
    expect(toggleRightPane(state, "files").tabs).toEqual([
      "monitor",
      "browser",
      "files",
    ]);
  });

  it("collapses without losing tabs and reopens on the next request", () => {
    const collapsed = collapseRightPane(opened("monitor", "browser"));
    expect(collapsed.open).toBe(false);
    expect(collapsed.tabs).toEqual(["monitor", "browser"]);
    expect(collapsed.active).toBe("browser");

    const reopened = openRightPane(collapsed, "monitor");
    expect(reopened.open).toBe(true);
    expect(reopened.active).toBe("monitor");
    expect(reopened.tabs).toEqual(["monitor", "browser"]);
  });

  it("has nothing to collapse when the pane is empty or already hidden", () => {
    expect(collapseRightPane(EMPTY_RIGHT_PANE)).toBe(EMPTY_RIGHT_PANE);
    const hidden = collapseRightPane(opened("monitor"));
    expect(collapseRightPane(hidden)).toBe(hidden);
  });

  it("walks the strip with arrows stopping at the ends, and Home/End", () => {
    const tabs = ["monitor", "browser", "files"] as const;
    expect(walkRightPaneTabs(tabs, "monitor", "ArrowLeft")).toBe("monitor");
    expect(walkRightPaneTabs(tabs, "monitor", "ArrowRight")).toBe("browser");
    expect(walkRightPaneTabs(tabs, "files", "ArrowRight")).toBe("files");
    expect(walkRightPaneTabs(tabs, "browser", "Home")).toBe("monitor");
    expect(walkRightPaneTabs(tabs, "browser", "End")).toBe("files");
    expect(walkRightPaneTabs(tabs, "browser", "ArrowUp")).toBeNull();
    expect(walkRightPaneTabs(tabs, "terminal", "ArrowRight")).toBeNull();
  });

  it("keeps the terminal alive and lists every pane once", () => {
    expect(KEEP_ALIVE_PANES).toEqual(new Set(["terminal"]));
    expect(new Set(RIGHT_PANE_ORDER).size).toBe(RIGHT_PANE_ORDER.length);
    expect((RIGHT_PANE_ORDER as readonly string[])).not.toContain("coworkers");
  });
});
