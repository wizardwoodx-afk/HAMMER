import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SiToolCard, toToolCallStatus } from "./tool-card";

afterEach(cleanup);

describe("toToolCallStatus", () => {
  it("maps the app's status spellings onto the catalog's lifecycle", () => {
    expect(toToolCallStatus("ok")).toBe("succeeded");
    expect(toToolCallStatus("error")).toBe("failed");
    expect(toToolCallStatus("running")).toBe("running");
    expect(toToolCallStatus(undefined)).toBe("running");
    expect(toToolCallStatus("exploded" as never)).toBe("running");
  });
});

describe("SiToolCard", () => {
  it("renders the mapped status on the root and the semantic dot", () => {
    render(
      <div>
        <SiToolCard tool="shell.run" status="running" durationMs={240} />
        <SiToolCard tool="fs.search" status="ok" durationMs={1200} />
        <SiToolCard tool="web.fetch" status="error" durationMs={90} />
      </div>,
    );
    const [running, succeeded, failed] = screen.getAllByTestId("tool-card");
    expect(running?.getAttribute("data-status")).toBe("running");
    expect(running?.querySelector('[data-testid="tool-card-dot"]')?.className).toContain(
      "bg-accent",
    );
    expect(succeeded?.getAttribute("data-status")).toBe("succeeded");
    expect(succeeded?.querySelector('[data-testid="tool-card-dot"]')?.className).toContain(
      "bg-status-success",
    );
    expect(failed?.getAttribute("data-status")).toBe("failed");
    expect(failed?.querySelector('[data-testid="tool-card-dot"]')?.className).toContain(
      "bg-status-danger",
    );
    expect(screen.getAllByTestId("tool-card-elapsed").map((el) => el.textContent)).toEqual([
      "· 240ms",
      "· 1200ms",
      "· 90ms",
    ]);
    expect(running?.closest(".si-ui-scope")).not.toBeNull();
  });

  it("keeps the full disclosure aria contract and folds args and result", async () => {
    const user = userEvent.setup();
    render(
      <SiToolCard
        tool="shell.run"
        status="ok"
        args={{ command: "cargo build" }}
        result="compiling…"
      />,
    );
    const toggle = screen.getByTestId("tool-card-toggle");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(toggle.getAttribute("aria-controls")).toBeTruthy();
    await user.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    const body = screen.getByTestId("tool-card-body");
    expect(body.getAttribute("role")).toBe("region");
    expect(body.getAttribute("aria-labelledby")).toBe(toggle.id);
    expect(screen.getByTestId("tool-card-args-grid").textContent).toContain("cargo build");
    expect(screen.getByTestId("tool-card-result-pre").textContent).toContain("compiling…");
  });

  it("cancel fires while running and never collapses the disclosure", async () => {
    const user = userEvent.setup();
    const onCancel = vi.fn();
    render(
      <SiToolCard tool="shell.run" status="running" args={{ command: "ls" }} onCancel={onCancel} />,
    );
    await user.click(screen.getByTestId("tool-card-toggle"));
    const toggle = screen.getByTestId("tool-card-toggle");
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    await user.click(screen.getByTestId("tool-card-cancel"));
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
  });

  it("hides cancel once the call is no longer running", () => {
    const { rerender } = render(
      <SiToolCard tool="shell.run" status="running" onCancel={() => undefined} />,
    );
    expect(screen.getByTestId("tool-card-cancel")).toBeTruthy();
    rerender(<SiToolCard tool="shell.run" status="ok" onCancel={() => undefined} />);
    expect(screen.queryByTestId("tool-card-cancel")).toBeNull();
  });

  it("reports controlled open transitions without closing on its own", async () => {
    const user = userEvent.setup();
    const onOpenChange = vi.fn();
    render(
      <SiToolCard tool="fs.search" status="running" args={{ query: "x" }} open onOpenChange={onOpenChange} />,
    );
    const toggle = screen.getByTestId("tool-card-toggle");
    await user.click(toggle);
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByTestId("tool-card-body")).toBeTruthy();
  });
});
