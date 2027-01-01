import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { StackTrace, stackTraceText, type StackFrame } from "./stack-trace";

/* A stack trace is evidence: the header must be the real error, every frame
   must be the real frame, and the copy text must match what is on screen. */

afterEach(cleanup);

const ERROR = {
  name: "TypeError",
  message: "Cannot read properties of undefined (reading 'trustScore')",
  code: "ERR_INVALID_STATE",
};

const FRAMES: StackFrame[] = [
  {
    id: "f0",
    functionName: "evaluateToolPolicy",
    file: "src/main/services/policyGateway.ts",
    line: 148,
    column: 22,
    inApp: true,
    source: [
      { line: 147, text: "  const binding = iam.bindingFor(actor, toolName)" },
      { line: 148, text: "  if (descriptor.trustScore < binding.minTrust) {" },
      { line: 149, text: "    return { verdict: 'deny', reason: 'below the trust floor' }" },
    ],
  },
  {
    id: "f1",
    functionName: "executeToolCall",
    file: "src/main/agent/runtime.ts",
    line: 812,
    column: 9,
    inApp: true,
  },
  {
    id: "f2",
    file: "node_modules/electron/cli.js",
    line: 44,
    inApp: false,
  },
  { id: "f3", functionName: "processTaskQueue", file: "src/main/agent/queue.ts", line: 77 },
  { id: "f4", functionName: "drain", file: "src/main/agent/queue.ts", line: 120 },
  { id: "f5", functionName: "tick", file: "src/main/agent/queue.ts", line: 154 },
  { id: "f6", functionName: "run", file: "src/main/agent/queue.ts", line: 203 },
  { id: "f7", functionName: "main", file: "src/main/index.ts", line: 31 },
];

describe("stack trace", () => {
  it("renders the real error header with its code", () => {
    render(<StackTrace error={ERROR} frames={FRAMES} />);
    expect(screen.getByRole("region", { name: "Stack trace: TypeError" })).toBeTruthy();
    expect(screen.getByText("TypeError")).toBeTruthy();
    expect(screen.getByText(ERROR.message)).toBeTruthy();
    expect(screen.getByText("ERR_INVALID_STATE")).toBeTruthy();
  });

  it("lists frames with function, file and position, labelled app vs dependency", () => {
    render(<StackTrace error={ERROR} frames={FRAMES} />);
    expect(screen.getByText("evaluateToolPolicy")).toBeTruthy();
    expect(screen.getByText("src/main/services/policyGateway.ts:148:22")).toBeTruthy();
    expect(screen.getByText("(anonymous)")).toBeTruthy();
    expect(screen.getAllByText("app")).toHaveLength(2);
    expect(screen.getByText("dependency")).toBeTruthy();
  });

  it("folds frames past the limit behind an honest count and unfolds them", async () => {
    const user = userEvent.setup();
    render(<StackTrace error={ERROR} frames={FRAMES} visibleFrames={4} />);
    expect(screen.queryByText("main")).toBeNull();
    const more = screen.getByRole("button", { name: "Show 4 more frames" });
    expect(more.getAttribute("aria-expanded")).toBe("false");
    await user.click(more);
    expect(screen.getByText("main")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Show fewer frames" })).toBeTruthy();
  });

  it("opens a frame to its source excerpt with the failing line marked", async () => {
    const user = userEvent.setup();
    render(<StackTrace error={ERROR} frames={FRAMES} />);
    const frame = screen.getByRole("button", { name: /evaluateToolPolicy/ });
    expect(frame.getAttribute("aria-expanded")).toBe("false");
    await user.click(frame);
    expect(frame.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText(/descriptor\.trustScore < binding\.minTrust/)).toBeTruthy();
    expect(screen.getByText("147")).toBeTruthy();
  });

  it("says so when a frame has no captured source", async () => {
    const user = userEvent.setup();
    render(<StackTrace error={ERROR} frames={FRAMES} />);
    await user.click(screen.getByRole("button", { name: /executeToolCall/ }));
    expect(screen.getByText("No source excerpt was captured for this frame.")).toBeTruthy();
  });

  it("opens the first N frames when asked", () => {
    render(<StackTrace error={ERROR} frames={FRAMES} defaultOpen={1} />);
    expect(screen.getByRole("button", { name: /evaluateToolPolicy/ }).getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByRole("button", { name: /executeToolCall/ }).getAttribute("aria-expanded")).toBe("false");
  });

  it("copies exactly the text it renders", async () => {
    const user = userEvent.setup();
    const onCopy = vi.fn();
    render(<StackTrace error={ERROR} frames={FRAMES} onCopy={onCopy} />);
    await user.click(screen.getByRole("button", { name: "Copy stack trace" }));
    expect(onCopy).toHaveBeenCalledTimes(1);
    const text = onCopy.mock.calls[0]?.[0] as string;
    expect(text.split("\n")[0]).toBe(`TypeError: ${ERROR.message} (ERR_INVALID_STATE)`);
    expect(text).toContain("at evaluateToolPolicy (src/main/services/policyGateway.ts:148:22)");
    expect(text).toContain("at <anonymous> (node_modules/electron/cli.js:44)");
  });

  it("is honest when no frames were captured", () => {
    render(<StackTrace error={ERROR} frames={[]} />);
    expect(screen.getByText("No frames were captured.")).toBeTruthy();
  });
});

describe("stackTraceText", () => {
  it("skips the position when the frame carries none", () => {
    expect(stackTraceText({ name: "Error", message: "boom" }, [{ file: "app.ts" }])).toBe(
      "Error: boom\n    at <anonymous> (app.ts)",
    );
  });
});
