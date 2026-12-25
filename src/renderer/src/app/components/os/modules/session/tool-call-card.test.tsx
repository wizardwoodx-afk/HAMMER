import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { useSelfImpulse } from "@/lib/stores/os-store";
import { ToolCallCard } from "./tool-call-card";
import type { LiveToolCall } from "./use-live-session";

function call(partial: Partial<LiveToolCall> = {}): LiveToolCall {
  return {
    id: "t1",
    tool: "subagent_spawn",
    input: "",
    output: "",
    status: "done",
    ...partial,
  };
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  useSelfImpulse.setState({ timelineDetail: "compact" });
});

describe("ToolCallCard facts", () => {
  it("never renders a bare '{}' input, a 0ms duration or a lone 01/01", () => {
    const { container } = render(
      <ToolCallCard call={call({ input: "{}", durationMs: 0 })} index={1} total={1} />,
    );
    const text = container.textContent ?? "";
    expect(text).not.toContain("{}");
    expect(text).not.toContain("0ms");
    expect(text).not.toContain("01/01");
  });

  it("shows the measured duration and the call counter when there are several calls", () => {
    const { container } = render(
      <ToolCallCard
        call={call({ input: "scout: scan the workspace", durationMs: 22_000 })}
        index={2}
        total={5}
      />,
    );
    const text = container.textContent ?? "";
    expect(text).toContain("scout: scan the workspace");
    expect(text).toContain("22s");
    expect(text).toContain("02/05");
  });

  it("ticks the real elapsed time while a call runs", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-22T13:00:10.000Z"));
    const { container } = render(
      <ToolCallCard
        call={call({
          status: "running",
          startedAtMs: Date.parse("2026-12-22T13:00:00.000Z"),
        })}
      />,
    );
    expect(container.textContent).toContain("10s");
  });

  it("says latency was not recorded instead of printing 0ms in the receipt", () => {
    useSelfImpulse.setState({ timelineDetail: "detailed" });
    const { container } = render(
      <ToolCallCard call={call({ input: "scout: scan", output: "done" })} defaultOpen />,
    );
    const text = container.textContent ?? "";
    expect(text).toContain("latency not recorded");
    expect(text).not.toContain("0ms");
  });
});
