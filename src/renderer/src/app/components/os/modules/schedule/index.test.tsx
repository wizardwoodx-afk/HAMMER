import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ScheduleModule } from "./index";

/* A failed schedule read is an error with a retry - never the "No scheduled
   runs yet" empty sentence. */

afterEach(() => {
  cleanup();
  delete (window as unknown as { selfimpulse?: unknown }).selfimpulse;
});

describe("ScheduleModule scheduled runs", () => {
  it("shows the read failure with a retry instead of the empty state", async () => {
    const listSchedules = vi
      .fn()
      .mockRejectedValueOnce(new Error("scheduler offline"))
      .mockResolvedValueOnce([]);
    (window as unknown as { selfimpulse: unknown }).selfimpulse = { listSchedules };

    render(<ScheduleModule />);

    expect(await screen.findByText(/Could not read the scheduled runs: scheduler offline/)).toBeTruthy();
    expect(screen.queryByText(/Nothing is scheduled yet/)).toBeNull();
    expect(screen.getByText("unavailable")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Retry" }));

    await waitFor(() => expect(listSchedules).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByText(/Could not read the scheduled runs/)).toBeNull());
    expect(screen.getByText(/Nothing is scheduled yet/)).toBeTruthy();
  });

  it("opens the form filled in from an idea, and pauses a running one", async () => {
    const updateSchedule = vi.fn().mockResolvedValue({});
    const row = {
      id: "s1", title: "Plan my week", prompt: "p", cron: "0 9 * * 1", enabled: true,
      permissionMode: "auto", folders: [], createdAt: "2026-01-01T00:00:00Z",
    };
    (window as unknown as { selfimpulse: unknown }).selfimpulse = {
      listSchedules: vi.fn().mockResolvedValue([row]),
      updateSchedule,
    };
    render(<ScheduleModule />);
    expect(await screen.findByText(/Every Monday at/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Pause Plan my week" }));
    await waitFor(() => expect(updateSchedule).toHaveBeenCalledWith("s1", { enabled: false }));

    fireEvent.click(screen.getByRole("button", { name: /Chase late payments/ }));
    expect((screen.getByLabelText("What should be done") as HTMLTextAreaElement).value).toMatch(/Do not send anything/);
    expect((screen.getByLabelText("Time") as HTMLInputElement).value).toBe("10:00");
  });

  it("asks before deleting an automation", async () => {
    const deleteSchedule = vi.fn().mockResolvedValue({});
    const row = {
      id: "s2", title: "Weekly tidy", prompt: "p", cron: "0 9 * * 1", enabled: true,
      permissionMode: "auto", folders: [], createdAt: "2026-01-01T00:00:00Z",
    };
    (window as unknown as { selfimpulse: unknown }).selfimpulse = {
      listSchedules: vi.fn().mockResolvedValue([row]),
      deleteSchedule,
    };
    render(<ScheduleModule />);
    expect(await screen.findByText(/Every Monday at/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Delete Weekly tidy" }));
    expect(deleteSchedule).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Confirm delete" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Keep" }));
    expect(deleteSchedule).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Delete Weekly tidy" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm delete" }));
    await waitFor(() => expect(deleteSchedule).toHaveBeenCalledWith("s2"));
  });
});
