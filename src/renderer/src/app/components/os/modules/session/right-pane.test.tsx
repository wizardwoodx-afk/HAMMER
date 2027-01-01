import { useState } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { RightPane } from "./right-pane";
import {
  EMPTY_RIGHT_PANE,
  closeRightPane,
  openRightPane,
  type RightPaneState,
} from "./right-pane-model";

/* the config runs without test globals, so Testing Library cannot register
   its own auto-cleanup: each test unmounts what it rendered */
afterEach(cleanup);

/** the real parent contract: opens focus, closes hand the front on */
function Harness({ initial }: { initial: RightPaneState }) {
  const [state, setState] = useState(initial);
  return (
    <RightPane
      state={state}
      onOpen={(id) => setState((current) => openRightPane(current, id))}
      onClose={(id) => setState((current) => closeRightPane(current, id))}
      renderPane={(id) => <div>content of {id}</div>}
    />
  );
}

function opened(...ids: Parameters<typeof openRightPane>[1][]): RightPaneState {
  return ids.reduce(openRightPane, EMPTY_RIGHT_PANE);
}

describe("right pane tab strip", () => {
  it("is a tablist of tabs wired to their panels", () => {
    render(<Harness initial={opened("monitor", "browser")} />);
    expect(screen.getByRole("tablist", { name: "Session panes" })).toBeTruthy();
    const tabs = screen.getAllByRole("tab");
    expect(tabs.map((tab) => tab.textContent)).toEqual(["Monitor", "Browser"]);
    const browser = screen.getByRole("tab", { name: "Browser" });
    expect(browser.getAttribute("aria-selected")).toBe("true");
    expect(browser.getAttribute("aria-controls")).toBe("session-pane-panel-browser");
    expect(browser.tabIndex).toBe(0);
    expect(
      screen.getByRole("tab", { name: "Monitor" }).getAttribute("aria-selected"),
    ).toBe("false");
    expect(
      screen.getByRole("tabpanel", { name: "Browser" }).textContent,
    ).toContain("content of browser");
  });

  it("shows only the frontmost pane, except the keep-alive terminal", () => {
    render(<Harness initial={opened("terminal", "monitor")} />);
    /* the monitor is frontmost; the terminal stays mounted, hidden */
    expect(screen.queryByText("content of monitor")).toBeTruthy();
    expect(screen.queryByText("content of terminal")).toBeTruthy();
    const terminalPanel = document.getElementById("session-pane-panel-terminal");
    expect(terminalPanel?.hasAttribute("hidden")).toBe(true);
    expect(terminalPanel?.textContent).toContain("content of terminal");
    expect(
      document
        .getElementById("session-pane-panel-monitor")
        ?.hasAttribute("hidden"),
    ).toBe(false);
  });

  it("unmounts a non-keep-alive pane that loses the front", async () => {
    const user = userEvent.setup();
    render(<Harness initial={opened("monitor", "browser")} />);
    await user.click(screen.getByRole("tab", { name: "Monitor" }));
    expect(screen.queryByText("content of browser")).toBeNull();
  });

  it("walks with arrows stopping at the ends, and Home/End", async () => {
    const user = userEvent.setup();
    render(<Harness initial={opened("monitor", "browser", "files")} />);
    /* the walk starts from the frontmost (roving) tab */
    const files = screen.getByRole("tab", { name: "Files" });
    files.focus();

    await user.keyboard("{ArrowLeft}");
    expect(screen.getByRole("tab", { name: "Browser" }).getAttribute("aria-selected")).toBe("true");
    expect(document.activeElement).toBe(screen.getByRole("tab", { name: "Browser" }));

    await user.keyboard("{ArrowLeft}");
    expect(document.activeElement).toBe(screen.getByRole("tab", { name: "Monitor" }));

    await user.keyboard("{ArrowLeft}");
    expect(document.activeElement).toBe(screen.getByRole("tab", { name: "Monitor" }));

    await user.keyboard("{End}");
    expect(document.activeElement).toBe(screen.getByRole("tab", { name: "Files" }));

    await user.keyboard("{ArrowRight}");
    expect(document.activeElement).toBe(screen.getByRole("tab", { name: "Files" }));

    await user.keyboard("{Home}");
    expect(document.activeElement).toBe(screen.getByRole("tab", { name: "Monitor" }));
  });

  it("closes the focused tab with Delete and fronts its neighbor", async () => {
    const user = userEvent.setup();
    render(<Harness initial={opened("monitor", "browser", "files")} />);
    const files = screen.getByRole("tab", { name: "Files" });
    files.focus();
    await user.keyboard("{Delete}");
    expect(screen.queryByRole("tab", { name: "Files" })).toBeNull();
    expect(screen.getByRole("tab", { name: "Browser" }).getAttribute("aria-selected")).toBe("true");
    expect(document.activeElement).toBe(screen.getByRole("tab", { name: "Browser" }));
  });

  it("the X closes a background tab without moving the front", async () => {
    const user = userEvent.setup();
    render(<Harness initial={opened("monitor", "browser")} />);
    await user.click(screen.getByRole("button", { name: "Close Task monitor" }));
    expect(screen.queryByRole("tab", { name: "Monitor" })).toBeNull();
    expect(screen.getByRole("tab", { name: "Browser" }).getAttribute("aria-selected")).toBe("true");
  });
});
