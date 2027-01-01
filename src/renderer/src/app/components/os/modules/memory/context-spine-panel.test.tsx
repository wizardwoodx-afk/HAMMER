import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { ContextSpinePanel } from "./context-spine-panel";

afterEach(() => {
  cleanup();
  delete (window as unknown as { selfimpulse?: unknown }).selfimpulse;
});

function install(api: Record<string, unknown>) {
  (window as unknown as { selfimpulse: unknown }).selfimpulse = api;
}

const STATUS = {
  enabled: true,
  totalIndexed: 4,
  sources: { files: 2, git: 1, powershell: 0, browser: 0, notes: 1 },
  lastIndexedAt: "2026-12-20T10:00:00.000Z",
  dbPath: ":memory:",
};

describe("ContextSpinePanel", () => {
  it("shows indexed status and renders source, path and snippet for search hits", async () => {
    const search = vi.fn(async () => ({
      citations: [
        {
          citationId: "cite-abc123",
          uri: "file:///work/release.md",
          title: "Release checklist",
          source: "files",
          snippet: "Ship on Friday after the smoke test passes.",
          hash: "h1",
          verified: true,
        },
      ],
      totalMatches: 1,
    }));
    install({
      contextSpineStatus: async () => STATUS,
      contextSpineSearch: search,
      contextSpineVerify: async () => ({ ok: false, verdict: "unverified", citations: [] }),
      contextSpineIndexAll: async () => STATUS,
    });

    render(<ContextSpinePanel />);
    expect(await screen.findByText(/4 indexed/)).toBeTruthy();
    expect(screen.getByText(/Last indexed/)).toBeTruthy();

    fireEvent.change(screen.getByLabelText("Search context spine"), {
      target: { value: "release checklist" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Search" }));

    expect(await screen.findByText("Release checklist")).toBeTruthy();
    expect(screen.getByText("file:///work/release.md")).toBeTruthy();
    expect(screen.getByText("Ship on Friday after the smoke test passes.")).toBeTruthy();
    expect(screen.getAllByText("files").length).toBeGreaterThan(0);
    expect(search).toHaveBeenCalledWith("release checklist");
  });

  it("shows supported citations and unsupported claims after verifying an answer", async () => {
    const verify = vi.fn(async () => ({
      ok: false,
      verdict: "unverified",
      citations: [
        {
          citationId: "cite-ok",
          uri: "file:///work/release.md",
          title: "Release checklist",
          source: "files",
          snippet: "Ship on Friday.",
          hash: "h1",
          verified: true,
        },
      ],
      missingCitations: ["cite-missing"],
      invalidCitations: ["cite-bogus"],
      reason: "Some citations could not be verified.",
    }));
    install({
      contextSpineStatus: async () => STATUS,
      contextSpineSearch: async () => ({ citations: [], totalMatches: 0 }),
      contextSpineVerify: verify,
      contextSpineIndexAll: async () => STATUS,
    });

    render(<ContextSpinePanel />);
    await screen.findByText(/4 indexed/);

    fireEvent.change(screen.getByLabelText("Answer to verify"), {
      target: { value: "It ships Friday [cite:cite-ok] and Monday [cite:cite-missing]." },
    });
    fireEvent.click(screen.getByRole("button", { name: "Verify answer" }));

    expect(await screen.findByText("Supported")).toBeTruthy();
    expect(screen.getByText("Release checklist")).toBeTruthy();
    expect(screen.getByText("cite-missing")).toBeTruthy();
    expect(screen.getByText("cite-bogus")).toBeTruthy();
    expect(screen.getByText("Some citations could not be verified.")).toBeTruthy();
    expect(verify).toHaveBeenCalledWith(
      "It ships Friday [cite:cite-ok] and Monday [cite:cite-missing].",
    );
  });

  it("reports a refused search as a plain error line", async () => {
    install({
      contextSpineStatus: async () => STATUS,
      contextSpineSearch: async () => {
        throw new Error("context spine is locked");
      },
      contextSpineVerify: async () => ({ ok: false, verdict: "unverified", citations: [] }),
      contextSpineIndexAll: async () => STATUS,
    });

    render(<ContextSpinePanel />);
    await screen.findByText(/4 indexed/);

    fireEvent.change(screen.getByLabelText("Search context spine"), {
      target: { value: "release" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Search" }));

    expect(await screen.findByRole("alert")).toHaveProperty(
      "textContent",
      "context spine is locked",
    );
  });
});
