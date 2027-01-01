import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  TestResults,
  deriveTestStatus,
  summarizeTests,
  type TestSuiteResult,
} from "./test-results";

/* The results surface repeats the runner's own numbers and nothing else:
   counts come from the rows, a failure opens to its own assertion text, and
   an empty run says it ran nothing instead of wearing a green check. */

afterEach(cleanup);

const SUITES: TestSuiteResult[] = [
  {
    id: "gateway",
    name: "src/main/services/policyGateway.test.ts",
    tests: [
      { id: "g1", name: "denies a tool below the trust floor", outcome: "passed", durationMs: 12 },
      {
        id: "g2",
        name: "fails closed when the gateway is unavailable",
        outcome: "failed",
        durationMs: 48,
        message: "expected deny but received allow",
        detail: "AssertionError: expected 'allow' to be 'deny'\n  at policyGateway.test.ts:212:27",
      },
      { id: "g3", name: "records the decision hash", outcome: "skipped" },
    ],
  },
  {
    id: "runtime",
    name: "src/main/agent/runtime.test.ts",
    tests: [
      { id: "r1", name: "journals the tool outcome", outcome: "passed", durationMs: 1200 },
      { id: "r2", name: "keeps the run alive while a step streams", outcome: "running" },
    ],
  },
];

describe("summarizeTests", () => {
  it("counts every outcome exactly once", () => {
    expect(summarizeTests(SUITES)).toEqual({
      total: 5,
      passed: 2,
      failed: 1,
      errored: 0,
      skipped: 1,
      running: 1,
    });
  });

  it("is all zeros for no suites", () => {
    expect(summarizeTests([])).toEqual({
      total: 0,
      passed: 0,
      failed: 0,
      errored: 0,
      skipped: 0,
      running: 0,
    });
  });
});

describe("deriveTestStatus", () => {
  it("lets a runner error win, then live rows, then failures", () => {
    expect(deriveTestStatus(SUITES, "The runner exited with code 1.")).toBe("error");
    expect(deriveTestStatus(SUITES)).toBe("running");
    expect(deriveTestStatus([{ id: "s", name: "s", tests: [{ id: "t", name: "t", outcome: "failed" }] }])).toBe("failed");
    expect(deriveTestStatus([{ id: "s", name: "s", tests: [{ id: "t", name: "t", outcome: "passed" }] }])).toBe("passed");
  });
});

describe("test results", () => {
  it("shows the counted summary and the derived status", () => {
    render(<TestResults suites={SUITES} durationMs={2_400} />);
    expect(screen.getByRole("region", { name: "Test results" })).toBeTruthy();
    expect(screen.getByText("Running")).toBeTruthy();
    expect(
      screen.getByText("2 passed · 1 failed · 1 skipped · 1 running · 2.4s"),
    ).toBeTruthy();
  });

  it("names every suite and gives each its own tally", () => {
    render(<TestResults suites={SUITES} />);
    expect(screen.getByRole("region", { name: "src/main/services/policyGateway.test.ts" })).toBeTruthy();
    expect(screen.getByRole("region", { name: "src/main/agent/runtime.test.ts" })).toBeTruthy();
    expect(screen.getByText("1/3")).toBeTruthy();
    expect(screen.getByText("1 failed")).toBeTruthy();
  });

  it("labels each row's outcome for assistive tech", () => {
    render(<TestResults suites={SUITES} />);
    expect(screen.getAllByRole("img", { name: "Passed" })).toHaveLength(2);
    expect(screen.getByRole("img", { name: "Failed" })).toBeTruthy();
    expect(screen.getByRole("img", { name: "Skipped" })).toBeTruthy();
    expect(screen.getByRole("img", { name: "Running" })).toBeTruthy();
  });

  it("opens a failure to its own message and detail, and closes it again", async () => {
    const user = userEvent.setup();
    render(<TestResults suites={SUITES} />);
    const row = screen.getByRole("button", { name: /fails closed when the gateway is unavailable/ });
    expect(row.getAttribute("aria-expanded")).toBe("false");
    await user.click(row);
    expect(row.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText("expected deny but received allow")).toBeTruthy();
    expect(screen.getByText(/expected 'allow' to be 'deny'/)).toBeTruthy();
    await user.click(row);
    expect(screen.queryByText("expected deny but received allow")).toBeNull();
  });

  it("keeps passing rows plain - nothing looks expandable that is not", () => {
    render(<TestResults suites={SUITES} />);
    expect(screen.queryByRole("button", { name: /denies a tool below the trust floor/ })).toBeNull();
  });

  it("renders a runner error as an alert over the suites", () => {
    render(<TestResults suites={[]} error="The runner exited with code 1." />);
    expect(screen.getByRole("alert").textContent).toContain("The runner exited with code 1.");
    expect(screen.getByText("Error")).toBeTruthy();
    expect(screen.queryByText("No tests ran")).toBeNull();
  });

  it("says it ran nothing when it ran nothing", () => {
    render(<TestResults suites={[]} />);
    expect(screen.getByText("No tests ran")).toBeTruthy();
  });

  it("honours an explicit status over the derived one", () => {
    render(<TestResults suites={SUITES} status="passed" />);
    expect(screen.getByText("Passed")).toBeTruthy();
  });
});
