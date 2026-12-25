import { describe, expect, it } from "vitest";
import {
  SimulatedDesktop,
  err,
  probeBackend,
  selectDesktopBackend,
  selectWithProbe,
  selectionStatus,
  type DesktopBackend,
} from "@co-think/devices";

const HOST: DesktopBackend = {
  capabilities: ["screen.read", "input.click"],
  async readScreen() {
    return { ok: true as const, value: { width: 1920, height: 1080, label: "host", capturedAt: 0 } };
  },
};

const BROKEN: DesktopBackend = {
  capabilities: ["screen.read"],
  async readScreen() {
    return err({ code: "devices/probe-failed", message: "screen capture unavailable", subsystem: "devices" });
  },
};

describe("backend precedence", () => {
  it("prefers a host backend over every other option", () => {
    const result = selectDesktopBackend({ hostBackend: HOST, deviceDesktopId: "device-7", localFirst: false });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.kind).toBe("host");
    expect(result.value.backend).toBe(HOST);
    expect(result.value.label).toBe("host desktop");
  });

  it("uses the rehearsal screen when a device owns the real screen and local-first is off", () => {
    const result = selectDesktopBackend({ deviceDesktopId: "device-7", localFirst: false });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.kind).toBe("simulated");
    expect(result.value.backend).toBeInstanceOf(SimulatedDesktop);
    expect(result.value.reason).toContain("device-7");
    expect(result.value.reason).toContain("owns the real screen");
  });

  it("labels the local-first rehearsal screen distinctly", () => {
    const result = selectDesktopBackend({ deviceDesktopId: "device-7", localFirst: true });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.label).toContain("local-first");
    expect(result.value.reason).not.toContain("device-7");
  });
});

describe("capability probe", () => {
  it("returns capabilities from a healthy backend", async () => {
    const result = await probeBackend(HOST);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value).toEqual(["screen.read", "input.click"]);
  });

  it("fails the probe when the screen cannot be read", async () => {
    const result = await probeBackend(BROKEN);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("devices/probe-failed");
  });

  it("falls back to the rehearsal screen when the host probe fails", async () => {
    const result = await selectWithProbe({ hostBackend: BROKEN, deviceDesktopId: "device-7", localFirst: false });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.kind).toBe("simulated");
    expect(result.value.reason).toContain("failed capability probe");
    expect(result.value.reason).toContain("device-7");
  });

  it("keeps a healthy host backend", async () => {
    const result = await selectWithProbe({ hostBackend: HOST, localFirst: true });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.kind).toBe("host");
  });
});

describe("journaled status", () => {
  it("records the chosen driver as a plain status record", () => {
    const selected = selectDesktopBackend({ hostBackend: HOST, localFirst: false });
    expect(selected.ok).toBe(true);
    if (!selected.ok) return;
    const status = selectionStatus(selected.value, 42);
    expect(status).toEqual({
      kind: "host",
      label: "host desktop",
      reason: selected.value.reason,
      real: true,
      at: 42,
    });

    const rehearsal = selectDesktopBackend({ localFirst: true });
    expect(rehearsal.ok).toBe(true);
    if (!rehearsal.ok) return;
    expect(selectionStatus(rehearsal.value, 43).real).toBe(false);
  });
});
