import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";
import {
  SiTrace,
  SiTraceEntry,
  SiTraceSummary,
  SiTraceTimeline,
  formatTraceTokens,
  toTraceStatus,
} from "./trace";
import type { SiTraceSpan } from "./trace";

afterEach(cleanup);

const SPANS: SiTraceSpan[] = [
  {
    id: "plan",
    name: "Plan run",
    status: "ok",
    durationMs: 100,
    tokens: 1200,
    children: [
      { id: "search", name: "web.search", status: "ok", durationMs: 320, tokens: 1000 },
      { id: "fetch", name: "web.fetch", status: "error", durationMs: 40 },
    ],
  },
  { id: "stream", name: "Stream answer", status: "running", durationMs: 200 },
  { id: "queued", name: "Cleanup", status: "waiting" },
];

function dotFor(label: string): Element {
  const dot = screen
    .getByText(label)
    .closest('[data-testid="trace-entry"]')
    ?.querySelector('[data-testid="trace-entry-dot"]');
  if (dot === null || dot === undefined) throw new Error(`dot for ${label} missing`);
  return dot;
}

describe("toTraceStatus", () => {
  it("maps the app's span statuses onto the catalog's four dot states", () => {
    expect(toTraceStatus("ok")).toBe("complete");
    expect(toTraceStatus("error")).toBe("error");
    expect(toTraceStatus("running")).toBe("running");
    expect(toTraceStatus("waiting")).toBe("pending");
    expect(toTraceStatus("cancelled")).toBe("pending");
    expect(toTraceStatus(undefined)).toBe("complete");
    expect(toTraceStatus("exploded" as never)).toBe("pending");
  });
});

describe("SiTraceTimeline", () => {
  it("renders the span tree with nested groups and mono telemetry", () => {
    render(<SiTraceTimeline spans={SPANS} />);
    expect(screen.getAllByTestId("trace-entry")).toHaveLength(5);
    const group = screen.getByText("web.search").closest('[data-testid="trace-group"]');
    expect(group).not.toBeNull();
    expect(group?.className).toContain("ml-5");
    const meta = screen
      .getByText("Plan run")
      .closest('[data-testid="trace-entry"]')
      ?.querySelector('[data-testid="trace-entry-meta"]');
    expect(meta?.textContent).toBe("+100ms · 1.2k tok");
    expect(screen.getByText("Plan run").closest(".si-ui-scope")).not.toBeNull();
  });

  it("encodes the mapped status in the dot fill", () => {
    render(<SiTraceTimeline spans={SPANS} />);
    expect(dotFor("Plan run").className).toContain("bg-ink");
    expect(dotFor("web.fetch").className).toContain("bg-status-danger");
    expect(dotFor("Cleanup").className).toContain("border-line");
    expect(dotFor("Cleanup").className).toContain("bg-canvas");
    expect(dotFor("Stream answer").className).toContain("bg-accent");
    expect(dotFor("Stream answer").className).toContain("animate-pulse");
  });

  it("drops duplicate ids so a cyclic span tree terminates", () => {
    const cyclic: SiTraceSpan[] = [
      { id: "a", name: "A", children: [{ id: "a", name: "A again" }, { id: "", name: "No id" }] },
    ];
    render(<SiTraceTimeline spans={cyclic} />);
    expect(screen.getAllByTestId("trace-entry")).toHaveLength(1);
    expect(screen.queryByText("A again")).toBeNull();
  });

  it("renders nothing in the spine for an empty span list", () => {
    render(<SiTraceTimeline spans={[]} />);
    expect(screen.queryAllByTestId("trace-entry")).toHaveLength(0);
  });
});

describe("SiTraceSummary", () => {
  it("totals the span tree in the telemetry format", () => {
    render(<SiTraceSummary spans={SPANS} />);
    const summary = screen.getByTestId("trace-summary");
    expect(summary.textContent).toContain("5 spans");
    expect(summary.textContent).toContain("+660ms");
    expect(summary.textContent).toContain("2.2k tok");
  });
});

describe("SiTraceEntry", () => {
  it("maps durationMs/tokens and folds an expandable body behind Show more", async () => {
    const user = userEvent.setup();
    render(
      <SiTrace>
        <SiTraceEntry title="web.search" status="ok" durationMs={320} tokens={1500} expandable>
          <p>matched 12 documents</p>
        </SiTraceEntry>
      </SiTrace>,
    );
    expect(screen.getByTestId("trace-entry-meta").textContent).toBe("+320ms · 1.5k tok");
    const toggle = screen.getByTestId("trace-entry-toggle");
    expect(toggle.getAttribute("data-state")).toBe("closed");
    expect(screen.queryByText("matched 12 documents")).toBeNull();
    await user.click(toggle);
    expect(toggle.getAttribute("data-state")).toBe("open");
    expect(screen.getByText("matched 12 documents")).toBeTruthy();
  });
});

describe("formatTraceTokens", () => {
  it("formats sub-thousand counts plainly and larger ones in k", () => {
    expect(formatTraceTokens(999)).toBe("999");
    expect(formatTraceTokens(1200)).toBe("1.2k");
    expect(formatTraceTokens(10_400)).toBe("10k");
  });
});
