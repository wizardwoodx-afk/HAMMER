import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SourcesList, type SourceItem } from "./sources-list";

/* A source row is only interactive when the host can actually do something
   with it: link with an href, button with a handler, plain text otherwise. */

afterEach(cleanup);

const SOURCES: SourceItem[] = [
  {
    id: "kernel",
    title: "Harness kernel: the seven-wall act pipeline",
    locator: "src/main/services/harnessKernel.ts",
    kind: "file",
    snippet: "The Policy Gateway evaluates before dispatch and fails closed if unavailable.",
    meta: "lines 40-118",
  },
  {
    id: "security",
    title: "Security layers that exist and what is wired",
    locator: "docs/SECURITY.md",
    href: "https://example.com/security",
    kind: "doc",
  },
  { id: "memory", title: "Operator preference: quiet chrome" },
];

describe("sources list", () => {
  it("renders numbered rows with title, locator, passage and meta", () => {
    render(<SourcesList sources={SOURCES} />);
    expect(screen.getByRole("region", { name: "Sources" })).toBeTruthy();
    expect(screen.getByText("3 sources")).toBeTruthy();
    expect(screen.getByText("1")).toBeTruthy();
    expect(screen.getByText("2")).toBeTruthy();
    expect(screen.getByText("3")).toBeTruthy();
    expect(screen.getByText("Harness kernel: the seven-wall act pipeline")).toBeTruthy();
    expect(screen.getByText("src/main/services/harnessKernel.ts")).toBeTruthy();
    expect(screen.getByText("lines 40-118")).toBeTruthy();
    expect(screen.getByText("file")).toBeTruthy();
  });

  it("keeps the source's own marker number when it has one", () => {
    render(<SourcesList sources={[{ ...SOURCES[0]!, index: 7 }]} />);
    expect(screen.getByText("7")).toBeTruthy();
    expect(screen.queryByText("1")).toBeNull();
  });

  it("linkifies only rows with an href", () => {
    render(<SourcesList sources={SOURCES} />);
    const link = screen.getByRole("link", { name: /Security layers/ });
    expect(link.getAttribute("href")).toBe("https://example.com/security");
    expect(link.getAttribute("rel")).toBe("noreferrer");
    expect(screen.queryByRole("link", { name: /Harness kernel/ })).toBeNull();
  });

  it("offers a button for rows the host can open, and calls back with the source", async () => {
    const user = userEvent.setup();
    const onOpenSource = vi.fn();
    render(<SourcesList sources={SOURCES} onOpenSource={onOpenSource} />);
    await user.click(screen.getByRole("button", { name: "Harness kernel: the seven-wall act pipeline" }));
    expect(onOpenSource).toHaveBeenCalledTimes(1);
    expect(onOpenSource.mock.calls[0]?.[0]).toMatchObject({ id: "kernel" });
    /* every row without a link becomes a button - the handler applies to all */
    expect(screen.getByRole("button", { name: "Operator preference: quiet chrome" })).toBeTruthy();
    expect(screen.getByRole("link", { name: /Security layers/ })).toBeTruthy();
  });

  it("shows bounded skeleton rows while loading, marked busy", () => {
    render(<SourcesList loading sources={SOURCES} />);
    expect(screen.getByRole("region", { name: "Sources" }).getAttribute("aria-busy")).toBe("true");
    expect(screen.getByRole("status", { name: "Loading sources" })).toBeTruthy();
    expect(screen.queryByText("Harness kernel: the seven-wall act pipeline")).toBeNull();
  });

  it("renders the bridge's message as an alert, not an empty list", () => {
    render(<SourcesList error="The source index did not answer." />);
    expect(screen.getByRole("alert").textContent).toContain("The source index did not answer.");
    expect(screen.queryByText("No sources yet")).toBeNull();
  });

  it("shows one quiet line when there is nothing", () => {
    render(<SourcesList />);
    expect(screen.getByText("No sources yet")).toBeTruthy();
    expect(screen.queryByRole("list")).toBeNull();
  });

  it("counts one source in the singular", () => {
    render(<SourcesList sources={[SOURCES[2]!]} />);
    expect(screen.getByText("1 source")).toBeTruthy();
  });
});
