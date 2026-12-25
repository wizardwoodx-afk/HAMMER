import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ScheduleModule } from "./index";

/* The autonomous routine and trigger runtime panels speak only to the real
   bridge: create/cancel go through autonomousRoute*, reload and test event go
   through window.selfimpulse.triggers. */

type Bridge = {
  listSchedules: ReturnType<typeof vi.fn>;
  autonomousListRoutines?: ReturnType<typeof vi.fn>;
  autonomousScheduleRoutine?: ReturnType<typeof vi.fn>;
  autonomousCancelRoutine?: ReturnType<typeof vi.fn>;
  triggers?: {
    status: ReturnType<typeof vi.fn>;
    reload: ReturnType<typeof vi.fn>;
    dispatchEvent: ReturnType<typeof vi.fn>;
  };
};

const ROUTINE = {
  id: "routine_1",
  name: "Nightly check",
  taskObjective: "Review overdue items",
  intervalMinutes: 30,
  cronOrInterval: "every 30m",
  enabled: true,
  nextRun: "2026-12-26T09:00:00.000Z",
  createdAt: "2026-12-25T00:00:00.000Z",
};

const STATUS = {
  initialized: true,
  configured: false,
  directory: "C:/data/triggers",
  manifestFile: "C:/data/triggers/company.yaml",
  revision: null,
  error: null,
};

function setBridge(bridge: Bridge) {
  (window as unknown as { selfimpulse: unknown }).selfimpulse = bridge;
}

afterEach(() => {
  cleanup();
  delete (window as unknown as { selfimpulse?: unknown }).selfimpulse;
});

describe("ScheduleModule background routines", () => {
  it("creates a routine through the bridge and refreshes the list", async () => {
    const routines = [ROUTINE];
    const list = vi.fn().mockImplementation(() => Promise.resolve([...routines]));
    const schedule = vi.fn().mockImplementation((input: { name: string; taskObjective: string; intervalMinutes: number }) => {
      routines.push({
        ...ROUTINE,
        id: "routine_2",
        name: input.name,
        taskObjective: input.taskObjective,
        intervalMinutes: input.intervalMinutes,
      });
      return Promise.resolve({});
    });
    setBridge({
      listSchedules: vi.fn().mockResolvedValue([]),
      autonomousListRoutines: list,
      autonomousScheduleRoutine: schedule,
      autonomousCancelRoutine: vi.fn().mockResolvedValue(true),
      triggers: {
        status: vi.fn().mockResolvedValue(STATUS),
        reload: vi.fn().mockResolvedValue(STATUS),
        dispatchEvent: vi.fn(),
      },
    });

    render(<ScheduleModule />);
    expect(await screen.findByText("Nightly check")).toBeTruthy();
    expect(screen.getByText(/Every 30 minutes/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "New routine" }));
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Morning sweep" } });
    fireEvent.change(screen.getByLabelText("Objective"), { target: { value: "Summarize new tasks" } });
    fireEvent.change(screen.getByLabelText("Every (minutes)"), { target: { value: "15" } });
    fireEvent.click(screen.getByRole("button", { name: "Schedule routine" }));

    await waitFor(() =>
      expect(schedule).toHaveBeenCalledWith({
        name: "Morning sweep",
        taskObjective: "Summarize new tasks",
        intervalMinutes: 15,
      }),
    );
    expect(await screen.findByText("Morning sweep")).toBeTruthy();
    await waitFor(() => expect(list).toHaveBeenCalledTimes(2));
  });

  it("cancels a routine through the bridge", async () => {
    const routines = [ROUTINE];
    const cancel = vi.fn().mockImplementation((id: string) => {
      const index = routines.findIndex((row) => row.id === id);
      if (index >= 0) routines.splice(index, 1);
      return Promise.resolve(index >= 0);
    });
    setBridge({
      listSchedules: vi.fn().mockResolvedValue([]),
      autonomousListRoutines: vi.fn().mockImplementation(() => Promise.resolve([...routines])),
      autonomousScheduleRoutine: vi.fn().mockResolvedValue({}),
      autonomousCancelRoutine: cancel,
      triggers: {
        status: vi.fn().mockResolvedValue(STATUS),
        reload: vi.fn().mockResolvedValue(STATUS),
        dispatchEvent: vi.fn(),
      },
    });

    render(<ScheduleModule />);
    expect(await screen.findByText("Nightly check")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Cancel routine Nightly check" }));
    await waitFor(() => expect(cancel).toHaveBeenCalledWith("routine_1"));
    await waitFor(() => expect(screen.queryByText("Nightly check")).toBeNull());
    expect(screen.getByText(/No background routines yet/)).toBeTruthy();
  });

  it("says when the routine bridge is unavailable instead of showing an empty list", async () => {
    setBridge({ listSchedules: vi.fn().mockResolvedValue([]) });
    render(<ScheduleModule />);
    expect(await screen.findByText(/Background routines are unavailable in this window/)).toBeTruthy();
    expect(await screen.findByText(/trigger runtime is unavailable in this window/)).toBeTruthy();
    expect(screen.queryByText(/No background routines yet/)).toBeNull();
  });
});

describe("ScheduleModule trigger runtime", () => {
  it("reloads the manifest and reports the new status", async () => {
    const reload = vi.fn().mockResolvedValue({
      ...STATUS,
      configured: true,
      revision: 3,
      error: null,
    });
    setBridge({
      listSchedules: vi.fn().mockResolvedValue([]),
      autonomousListRoutines: vi.fn().mockResolvedValue([]),
      autonomousScheduleRoutine: vi.fn(),
      autonomousCancelRoutine: vi.fn(),
      triggers: {
        status: vi.fn().mockResolvedValue(STATUS),
        reload,
        dispatchEvent: vi.fn(),
      },
    });

    render(<ScheduleModule />);
    expect(await screen.findByText("Not configured")).toBeTruthy();
    expect(screen.getByText("No manifest loaded")).toBeTruthy();
    expect(screen.getByText("C:/data/triggers/company.yaml")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Reload manifest" }));
    await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
    expect(await screen.findByText("Configured")).toBeTruthy();
    expect(screen.getByText("3")).toBeTruthy();
  });

  it("sends a test event with the entered trigger id and shows admission or refusal", async () => {
    const dispatchEvent = vi
      .fn()
      .mockResolvedValueOnce({
        admitted: true,
        triggerId: "invoice.received",
        eventId: "evt_1",
        fingerprint: "fp_1",
        queuedAt: "2026-12-25T10:00:00.000Z",
      })
      .mockResolvedValueOnce({
        admitted: false,
        triggerId: "invoice.received",
        reason: "no_matching_trigger",
        detail: "No trigger matches this delivery.",
      });
    setBridge({
      listSchedules: vi.fn().mockResolvedValue([]),
      autonomousListRoutines: vi.fn().mockResolvedValue([]),
      autonomousScheduleRoutine: vi.fn(),
      autonomousCancelRoutine: vi.fn(),
      triggers: {
        status: vi.fn().mockResolvedValue(STATUS),
        reload: vi.fn().mockResolvedValue(STATUS),
        dispatchEvent,
      },
    });

    render(<ScheduleModule />);
    const input = await screen.findByLabelText("Trigger id");
    fireEvent.change(input, { target: { value: "  invoice.received  " } });
    fireEvent.click(screen.getByRole("button", { name: "Send test event" }));

    await waitFor(() => expect(dispatchEvent).toHaveBeenCalledWith({ triggerId: "invoice.received" }));
    expect(await screen.findByText("Admitted")).toBeTruthy();
    expect(screen.getByText("evt_1")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Send test event" }));
    expect(await screen.findByText("Refused")).toBeTruthy();
    expect(screen.getByText(/No trigger matches this delivery/)).toBeTruthy();
  });

  it("shows an error from the manifest load honestly", async () => {
    setBridge({
      listSchedules: vi.fn().mockResolvedValue([]),
      autonomousListRoutines: vi.fn().mockResolvedValue([]),
      triggers: {
        status: vi.fn().mockResolvedValue({
          ...STATUS,
          manifestFile: "",
          error: "company.yaml: unknown trigger type",
        }),
        reload: vi.fn().mockResolvedValue(STATUS),
        dispatchEvent: vi.fn(),
      },
    });

    render(<ScheduleModule />);
    expect(await screen.findByText("manifest error")).toBeTruthy();
    expect(screen.getByText("company.yaml: unknown trigger type")).toBeTruthy();
  });
});
