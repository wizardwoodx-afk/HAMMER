import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useSelfImpulse } from "@/lib/stores/os-store";
import type { OsSessionDetail } from "@/lib/types/selfimpulse";
import { keptTaskSession, SessionModule } from "./index";

/* A focused session whose backend read fails must say the open failed and
   offer the retry - not flash the "No session open" empty state. While the
   read is in flight the module waits under the quiet labelled status: no
   placeholder skeleton is ever painted in the session's name. */

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  delete (window as unknown as { selfimpulse?: unknown }).selfimpulse;
  useSelfImpulse.setState({ activeSessionId: null, activeModule: "home" });
});

describe("SessionModule session open", () => {
  it("shows the open failure with a retry instead of the empty state", async () => {
    const getTask = vi
      .fn()
      .mockRejectedValueOnce(new Error("the task store is locked"))
      .mockResolvedValueOnce(null);
    (window as unknown as { selfimpulse: unknown }).selfimpulse = { getTask };
    useSelfImpulse.setState({ activeSessionId: "task-1", activeModule: "session" });

    render(<SessionModule />);

    expect(await screen.findByText("Could not open this session")).toBeTruthy();
    expect(screen.getByText("the task store is locked")).toBeTruthy();
    expect(screen.queryByText("No session open")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Retry" }));

    await waitFor(() => expect(getTask).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByText("Could not open this session")).toBeNull());
  });

  it("names the missing bridge instead of pretending nothing is open", async () => {
    useSelfImpulse.setState({ activeSessionId: "task-1", activeModule: "session" });
    render(<SessionModule />);

    expect(await screen.findByText("Could not open this session")).toBeTruthy();
    expect(screen.getByText("The desktop bridge is unavailable in this window.")).toBeTruthy();
    expect(screen.queryByText("No session open")).toBeNull();
  });
});

describe("SessionModule boot wait", () => {
  it("shows nothing for 160ms, then the chat's own shape under a spoken label", () => {
    vi.useFakeTimers();
    const getTask = vi.fn(() => new Promise<never>(() => {}));
    (window as unknown as { selfimpulse: unknown }).selfimpulse = { getTask };
    useSelfImpulse.setState({ activeSessionId: "task-1", activeModule: "session" });

    const { container } = render(<SessionModule />);

    /* the old mirror skeleton announced "Loading Session"; it is gone */
    expect(container.querySelector("[aria-label='Loading Session']")).toBeNull();
    expect(container.querySelector("[role='status']")).toBeNull();

    act(() => vi.advanceTimersByTime(159));
    expect(container.querySelector("[role='status']")).toBeNull();

    act(() => vi.advanceTimersByTime(1));
    expect(screen.getByRole("status").textContent).toContain("Loading session…");
  });
});

describe("session refresh law", () => {
  it("keeps the session already on screen only when the same id is re-read", () => {
    const shown = { id: "task-1", title: "Mine" } as OsSessionDetail;

    expect(keptTaskSession(shown, "task-1")).toBe(shown);
    expect(keptTaskSession(shown, "task-2")).toBeNull();
    expect(keptTaskSession(null, "task-1")).toBeNull();
  });
});

describe("a new chat and the ones in the sidebar", () => {
  it("words waiting to be sent let go of the chat that was open", () => {
    useSelfImpulse.setState({ activeSessionId: "task-old", activeModule: "home", composerDraft: "Write to the supplier" });
    act(() => useSelfImpulse.getState().setModule("session"));
    expect(useSelfImpulse.getState().activeSessionId).toBeNull();
    useSelfImpulse.setState({ composerDraft: "" });
  });

  it("gives way when another chat is chosen", async () => {
    const getTask = vi.fn().mockRejectedValue(new Error("read the old one"));
    (window as unknown as { selfimpulse: unknown }).selfimpulse = { getTask };
    render(<SessionModule />);
    act(() => useSelfImpulse.getState().requestNewSession());
    expect(getTask).not.toHaveBeenCalled();
    act(() => useSelfImpulse.getState().openSession("task-old"));
    /* it used to stay on the new chat and never read the chosen one */
    expect(await screen.findByText("read the old one")).toBeTruthy();
    expect(getTask).toHaveBeenCalledWith("task-old");
  });
});
