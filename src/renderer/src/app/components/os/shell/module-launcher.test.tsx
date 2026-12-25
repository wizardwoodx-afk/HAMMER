import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { TooltipProvider } from "../../ui/tooltip";
import { NAV_BY_MODULE, NAV_SECTIONS, RAIL_MODULES } from "../../../lib/nav";
import { useOsBoot } from "../../../lib/stores/os-boot-store";
import type {
  ModuleId,
  OsChangeRequest,
  OsMessage,
} from "../../../lib/types/selfimpulse";
import { ModuleLauncher } from "./module-launcher";

/* ============================================================================
   The module launcher: every destination grouped by the registry's sections,
   real-only status, and the search/arrow/enter/escape keyboard model.
   ========================================================================= */

function message(id: string, unread: boolean): OsMessage {
  return {
    id,
    threadId: `thread-${id}`,
    fromId: "member-1",
    channel: "slack",
    subject: `Subject ${id}`,
    body: "Body",
    at: new Date(0).toISOString(),
    unread,
    starred: false,
    labels: [],
    replies: [],
    sessionId: null,
  };
}

function changeRequest(id: string, status: OsChangeRequest["status"]): OsChangeRequest {
  return {
    id,
    number: 1,
    title: `Change ${id}`,
    agentId: "agent-1",
    branch: "main",
    status,
    summary: "",
    files: [],
    additions: 0,
    deletions: 0,
    createdAt: new Date(0).toISOString(),
    updatedAt: new Date(0).toISOString(),
    comments: [],
    checks: [],
    reviewerId: "member-1",
  };
}

function renderLauncher(
  onSelect: (id: ModuleId) => void = vi.fn(),
  activeModule: ModuleId = "home",
): { onSelect: (id: ModuleId) => void; trigger: HTMLElement } {
  render(
    createElement(
      TooltipProvider,
      null,
      createElement(ModuleLauncher, { side: "right", activeModule, onSelect }),
    ),
  );
  return {
    onSelect,
    trigger: screen.getByRole("button", { name: "More places" }),
  };
}

function openLauncher(): void {
  fireEvent.click(screen.getByRole("button", { name: "More places" }));
}

function press(key: string, init: KeyboardEventInit = {}): void {
  const target = document.activeElement ?? document.body;
  fireEvent.keyDown(target, { key, ...init });
}

beforeEach(() => {
  useOsBoot.setState((state) => ({
    data: { ...state.data, messages: [], changeRequests: [] },
  }));
});

afterEach(cleanup);

describe("module launcher anatomy", () => {
  it("keeps every rail destination, grouped by the registry's sections", () => {
    renderLauncher();
    openLauncher();

    for (const section of NAV_SECTIONS) {
      expect(screen.getByText(section.label)).toBeTruthy();
    }
    for (const id of RAIL_MODULES) {
      const label = NAV_BY_MODULE[id]?.label;
      if (!label) continue;
      expect(screen.getByRole("button", { name: label })).toBeTruthy();
    }
  });

  it("marks the active module, mapping the detail route to its list", () => {
    renderLauncher(vi.fn(), "session");
    openLauncher();
    expect(
      screen.getByRole("button", { name: "Sessions" }).getAttribute("aria-current"),
    ).toBe("page");
  });

  it("badges only real counts and keeps them out of the visible label", () => {
    useOsBoot.setState((state) => ({
      data: {
        ...state.data,
        messages: [message("m1", true), message("m2", true), message("m3", false)],
        changeRequests: [
          changeRequest("cr1", "open"),
          changeRequest("cr2", "merged"),
        ],
      },
    }));
    renderLauncher();
    openLauncher();

    expect(screen.getByRole("button", { name: "Inbox 2 unread" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Review 1 open" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Home" })).toBeTruthy();
  });

  it("shows the G-key hint for modules the chord map knows", () => {
    renderLauncher();
    openLauncher();
    const home = screen.getByRole("button", { name: "Home" });
    expect(home.textContent).toContain("G H");
    const extensions = screen.getByRole("button", { name: "Extensions" });
    expect(extensions.textContent).not.toMatch(/G /);
  });
});

describe("module launcher keyboard model", () => {
  it("filters as you type, highlights matches, and edits with backspace", () => {
    renderLauncher();
    openLauncher();

    press("d");
    press("r");
    press("i");
    /* the matching substring splits the label, so query by accessible name */
    expect(screen.getByRole("button", { name: "Drive" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Home" })).toBeNull();
    expect(screen.queryByText("Workspace")).toBeNull();

    press("Backspace");
    press("Backspace");
    press("Backspace");
    expect(screen.getByRole("button", { name: "Home" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Sessions" })).toBeTruthy();
  });

  it("moves focus with the arrows, wrapping at the ends", () => {
    renderLauncher();
    openLauncher();
    expect(document.activeElement?.textContent).toContain("Home");

    press("ArrowDown");
    expect(document.activeElement?.textContent).toContain("Sessions");

    press("ArrowUp");
    press("ArrowUp");
    expect(document.activeElement?.textContent).toContain("Profile");
  });

  it("opens the focused module on Enter and returns focus to the trigger", async () => {
    const { onSelect, trigger } = renderLauncher();
    openLauncher();
    press("ArrowDown");
    press("Enter");

    expect(onSelect).toHaveBeenCalledWith("sessions");
    await waitFor(() => expect(document.activeElement).toBe(trigger));
  });

  it("clears the filter on Escape before it closes, then restores the trigger", async () => {
    const { trigger } = renderLauncher();
    openLauncher();
    press("d");
    expect(screen.queryByRole("button", { name: "Home" })).toBeNull();

    press("Escape");
    expect(screen.getByRole("button", { name: "Home" })).toBeTruthy();
    expect(screen.getByRole("navigation", { name: "All places" })).toBeTruthy();

    press("Escape");
    await waitFor(() =>
      expect(screen.queryByRole("navigation", { name: "All places" })).toBeNull(),
    );
    await waitFor(() => expect(document.activeElement).toBe(trigger));
  });

  it("toggles from the launcher chord", () => {
    renderLauncher();
    fireEvent.keyDown(window, { key: "m", ctrlKey: true, shiftKey: true });
    expect(screen.getByRole("navigation", { name: "All places" })).toBeTruthy();

    fireEvent.keyDown(window, { key: "m", ctrlKey: true, shiftKey: true });
    expect(screen.queryByRole("navigation", { name: "All places" })).toBeNull();
  });

  it("states an honest empty result and lets the filter be cleared", () => {
    renderLauncher();
    openLauncher();
    press("q");
    press("q");
    press("q");
    expect(screen.getByText(/No place matches/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Show all places" }));
    expect(screen.getByRole("button", { name: "Home" })).toBeTruthy();
  });
});

/* ============================================================================
   Visibility: the open panel is a body portal, every item sits inside the
   panel's own scroll owner, and no second floating layer (the tooltip) can
   cover the panel's edge while it is open.
   ========================================================================= */

describe("module launcher stays fully visible", () => {
  it("portals the panel out of the sidebar, so no adjacent pane can clip it", () => {
    renderLauncher();
    openLauncher();
    const panel = screen.getAllByLabelText("All places")[0]!;
    expect(document.body.contains(panel)).toBe(true);
    /* not nested inside the sidebar that hosts the trigger */
    expect(panel.closest("[data-sidebar-zone]")).toBeNull();
    expect(panel.contains(screen.getByRole("button", { name: "More places" }))).toBe(false);
  });

  it("renders every module item inside the panel's bounded scroll owner", () => {
    renderLauncher();
    openLauncher();
    const panel = screen.getAllByLabelText("All places")[0]!;
    const list = panel.querySelector<HTMLElement>(".si-atlas-list");
    expect(list).toBeTruthy();
    /* the list never grows past the viewport: short windows scroll, never clip */
    expect(readFileSync(resolve(__dirname, "column.css"), "utf8")).toMatch(/\.si-atlas-list \{[^}]*overflow-y: auto/);

    for (const id of RAIL_MODULES) {
      const label = NAV_BY_MODULE[id]?.label;
      if (!label) continue;
      const row = screen.getByRole("button", { name: label });
      expect(panel.contains(row)).toBe(true);
      expect(list!.contains(row)).toBe(true);
    }
  });

  it("never stacks the tooltip over the open panel", async () => {
    const { trigger } = renderLauncher();
    fireEvent.focus(trigger);
    await waitFor(() => expect(screen.getByRole("tooltip")).toBeTruthy());

    openLauncher();
    expect(screen.queryByRole("tooltip")).toBeNull();
  });
});
