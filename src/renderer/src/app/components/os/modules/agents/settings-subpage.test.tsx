import { createElement } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { OsAgent } from "@/lib/types/selfimpulse";
import { DetailSettings } from "./detail-settings";
import {
  captureSubpageScroll,
  findScrollParent,
  restoreSubpageScroll,
} from "./settings-subpage";

const agent = {
  id: "agt_1",
  name: "Vela",
  slug: "vela",
  title: "Release engineer",
  role: "engineer",
  department: "engineering",
  status: "active",
  description: "",
  bio: "",
  prompt: "Ship releases.",
  modelId: "claude-sonnet-4-5",
  temperature: 0.2,
  permissions: [{ name: "shell", mode: "default", approver: "human" }],
  skills: [],
  tools: ["shell", "read"],
  commands: [],
  connectors: [],
  accentIndex: 0,
  glyph: "V",
  stats: {
    sessionsCompleted: 0,
    totalTokens: 0,
    totalCost: 0,
    successRate: 0,
    lastActiveAt: new Date(0).toISOString(),
  },
  createdAt: new Date(0).toISOString(),
  isPrimary: false,
  budgetPerSession: 2,
} as unknown as OsAgent;

afterEach(cleanup);

function openSection(name: string): void {
  const toggle = screen.getByRole("button", { name });
  if (toggle.getAttribute("aria-expanded") === "false") fireEvent.click(toggle);
}

describe("subpage scroll memory", () => {
  it("finds the closest genuinely scrolling ancestor", () => {
    const outer = document.createElement("div");
    outer.style.overflowY = "auto";
    Object.defineProperty(outer, "scrollHeight", { value: 500, configurable: true });
    Object.defineProperty(outer, "clientHeight", { value: 200, configurable: true });
    const inner = document.createElement("div");
    const leaf = document.createElement("button");
    inner.append(leaf);
    outer.append(inner);
    document.body.append(outer);
    try {
      expect(findScrollParent(leaf)).toBe(outer);
    } finally {
      outer.remove();
    }
  });

  it("captures and restores the exact scroll offset", () => {
    const scroller = document.createElement("div");
    scroller.style.overflowY = "scroll";
    Object.defineProperty(scroller, "scrollHeight", { value: 900, configurable: true });
    Object.defineProperty(scroller, "clientHeight", { value: 300, configurable: true });
    const leaf = document.createElement("div");
    scroller.append(leaf);
    document.body.append(scroller);
    try {
      scroller.scrollTop = 120;
      const memory = captureSubpageScroll(leaf);
      expect(memory.element).toBe(scroller);
      expect(memory.top).toBe(120);
      scroller.scrollTop = 0;
      restoreSubpageScroll(memory);
      expect(scroller.scrollTop).toBe(120);
    } finally {
      scroller.remove();
    }
  });
});

describe("DetailSettings subpage", () => {
  it("opens Permissions in place, then restores scroll and focus on back", async () => {
    render(
      <div data-testid="scroller" style={{ overflowY: "auto", height: 200 }}>
        <TooltipProvider>
          <DetailSettings agent={agent} />
        </TooltipProvider>
      </div>,
    );
    const scroller = screen.getByTestId("scroller");
    Object.defineProperty(scroller, "scrollHeight", { value: 2000, configurable: true });
    Object.defineProperty(scroller, "clientHeight", { value: 200, configurable: true });
    scroller.scrollTop = 120;

    openSection("Rules");
    const opener = screen.getByRole("button", { name: "Open permission settings" });
    opener.focus();
    fireEvent.click(opener);

    expect(screen.getByRole("heading", { name: "Permissions" })).toBeTruthy();
    expect(screen.getByText("shell")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Brain" })).toBeNull();

    scroller.scrollTop = 0;
    fireEvent.click(screen.getByRole("button", { name: "Back" }));

    await waitFor(() => expect(scroller.scrollTop).toBe(120));
    expect(document.activeElement).toBe(opener);
    expect(screen.getByRole("button", { name: "Brain" })).toBeTruthy();
  });

  it("backs out of the subpage on Escape too", async () => {
    render(
      createElement(TooltipProvider, null, createElement(DetailSettings, { agent })),
    );
    openSection("Rules");
    fireEvent.click(screen.getByRole("button", { name: "Open permission settings" }));
    const subpage = screen.getByRole("region", { name: "Permissions" });
    fireEvent.keyDown(subpage, { key: "Escape" });
    await waitFor(() =>
      expect(screen.queryByRole("heading", { name: "Permissions" })).toBeNull(),
    );
    expect(screen.getByRole("button", { name: "Brain" })).toBeTruthy();
  });

  it("keeps the danger zone quiet and gates deletion behind the typed name", () => {
    render(
      createElement(TooltipProvider, null, createElement(DetailSettings, { agent })),
    );
    openSection("Danger zone");
    const open = screen.getByRole("button", { name: "Delete this agent" });
    fireEvent.click(open);

    const confirm = screen.getByRole("button", { name: "Delete agent" }) as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
    const field = screen.getByLabelText("Agent name") as HTMLInputElement;
    fireEvent.change(field, { target: { value: "Vela" } });
    // no registry record or delete bridge in this window: a typed name cannot pretend
    expect(confirm.disabled).toBe(true);
    expect(screen.getByText(/no registry record in this window/)).toBeTruthy();
  });
});
