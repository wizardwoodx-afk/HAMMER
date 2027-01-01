/**
 * REGRESSION: every background drive from the coordinator's sync entry points
 * was a bare `void this.drive(...)`. The loop normally settles its own errors,
 * but when that error path itself fails the returned promise rejects with
 * nobody attached, which surfaces as an unhandled rejection. The detached
 * helper must catch it and log it instead.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { createTestEngine, type TestEngineHandle } from "@co-think/testkit";

describe("coordinator detached drives", () => {
  let handle: TestEngineHandle | null = null;

  afterEach(() => {
    handle?.close();
    handle = null;
  });

  it("catches and logs a rejecting drive instead of leaving it unhandled", async () => {
    handle = createTestEngine();
    const coordinator = handle.engine.coordinator;
    const run = coordinator.createRun("Detached drive failure");
    handle.engine.runs.updateStatus(run.id, "ready", new Date().toISOString());

    // A failing error path is what makes drive() reject.
    const drive = vi.fn(() => Promise.reject(new Error("drive exploded")));
    (coordinator as unknown as { drive: typeof drive }).drive = drive;

    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown): void => {
      unhandled.push(reason);
    };
    process.on("unhandledRejection", onUnhandled);
    try {
      coordinator.resume(run.id);
      await vi.waitFor(() => expect(warn).toHaveBeenCalled());
      // Give a would-be unhandled rejection its turn to surface.
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(unhandled).toEqual([]);
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining("[coordinator] background drive failed"),
        expect.objectContaining({ message: "drive exploded" })
      );
    } finally {
      process.off("unhandledRejection", onUnhandled);
      warn.mockRestore();
    }
  });
});
