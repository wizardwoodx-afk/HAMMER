import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { SubagentRun } from "@shared/types";
import { RunRecordRow } from "./run-record-row";

/* ============================================================================
   The thread/task-monitor run row is a REAL disclosure over the persisted
   SubagentRun record: a Completed row opens to the work it did (result,
   error, transcript turns), and a record with no transcript says so instead
   of inventing steps.
   ========================================================================= */

function run(partial: Partial<SubagentRun> = {}): SubagentRun {
  return {
    id: "run_1",
    taskId: "task_1",
    role: "research",
    instruction: "Read the docs",
    status: "completed",
    startedAt: "2026-12-18T10:00:00.000Z",
    endedAt: "2026-12-18T10:01:30.000Z",
    ...partial,
  };
}

afterEach(cleanup);

describe("run record row", () => {
  it("expands a completed row into the persisted record", () => {
    render(
      <RunRecordRow
        run={run({
          result: {
            summary: "Found the failing test",
            findings: ["retry loop drops the abort"],
            artifacts: ["out/report.md"],
          },
        })}
      />,
    );
    const row = screen.getByRole("button", { name: /research sub-agent/i });
    expect(row.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(row);
    expect(row.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText("Found the failing test")).toBeTruthy();
    expect(screen.getByText("retry loop drops the abort")).toBeTruthy();
    expect(screen.getByText("out/report.md")).toBeTruthy();
    /* the real duration from the record's own stamps rides the row header */
    expect(within(row).getByText("1:30")).toBeTruthy();
  });

  it("shows the error verbatim and says when no transcript was recorded", () => {
    render(
      <RunRecordRow run={run({ status: "failed", error: "context window exceeded" })} />,
    );
    const row = screen.getByRole("button", { name: /research sub-agent/i });
    fireEvent.click(row);
    expect(screen.getByText("context window exceeded")).toBeTruthy();
    expect(screen.getByText(/No transcript recorded for this run/)).toBeTruthy();
  });

  it("renders the recorded transcript turns when the backend kept them", () => {
    render(
      <RunRecordRow
        run={run({
          turns: [
            { role: "user", content: "Read the docs", at: "2026-12-18T10:00:00.000Z" },
            { role: "assistant", content: "read 4 files", at: "2026-12-18T10:01:00.000Z" },
          ],
        })}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: /research sub-agent/i }));
    expect(screen.getByText("read 4 files")).toBeTruthy();
    expect(screen.queryByText(/No transcript recorded/)).toBeNull();
  });

  it("keys the disclosure on a button with aria-controls once open", () => {
    render(<RunRecordRow run={run()} />);
    const row = screen.getByRole("button", { name: /research sub-agent/i });
    expect(row.getAttribute("aria-controls")).toBeNull();
    fireEvent.click(row);
    const panelId = row.getAttribute("aria-controls");
    expect(panelId).toBeTruthy();
    expect(document.getElementById(panelId as string)).toBeTruthy();
    /* the same button closes it again */
    fireEvent.click(row);
    expect(row.getAttribute("aria-expanded")).toBe("false");
  });

  it("reopens the record when the roster focuses it again", () => {
    const { rerender } = render(<RunRecordRow run={run()} />);
    const row = screen.getByRole("button", { name: /research sub-agent/i });
    fireEvent.click(row); // reader opens it…
    fireEvent.click(row); // …and closes it
    expect(row.getAttribute("aria-expanded")).toBe("false");
    /* the same run chosen from the roster pill is a new signal, not a no-op */
    rerender(<RunRecordRow run={run()} openSignal={1} />);
    expect(row.getAttribute("aria-expanded")).toBe("true");
  });

  it("speaks its status vocabulary from the record: Working, Completed, Cancelled", () => {
    const { rerender } = render(<RunRecordRow run={run({ status: "running" })} />);
    let row = screen.getByRole("button", { name: /research sub-agent/i });
    expect(within(row).getByText("Working")).toBeTruthy();
    /* the running indicator is the radar, and the real start stamp rides along */
    expect(row.querySelector('[data-component="soft-radar"]')).toBeTruthy();
    expect(within(row).getByText(/^Started /)).toBeTruthy();

    rerender(<RunRecordRow run={run()} />);
    row = screen.getByRole("button", { name: /research sub-agent/i });
    expect(within(row).getByText("Completed")).toBeTruthy();

    rerender(<RunRecordRow run={run({ status: "cancelled", endedAt: undefined })} />);
    row = screen.getByRole("button", { name: /research sub-agent/i });
    expect(within(row).getByText("Cancelled")).toBeTruthy();
  });

  it("keeps the record's own status word in the opened detail", () => {
    render(<RunRecordRow run={run({ status: "running" })} />);
    fireEvent.click(screen.getByRole("button", { name: /research sub-agent/i }));
    expect(screen.getByText("running")).toBeTruthy();
  });
});
