import { afterEach, describe, expect, it } from "vitest";
import { invokeSovereign, SOVEREIGN_CHANNELS } from "./sovereign-bridge";

function setSovereign(value: unknown): void {
  (window as unknown as { selfimpulse?: unknown }).selfimpulse = value;
}

afterEach(() => {
  delete (window as unknown as { selfimpulse?: unknown }).selfimpulse;
});

describe("invokeSovereign", () => {
  it("refuses honestly when the bridge is absent", async () => {
    const result = await invokeSovereign(SOVEREIGN_CHANNELS.kernelRings);
    expect(result).toMatchObject({ ok: false, error: { code: "bridge_missing" } });
  });

  it("refuses a channel the bridge does not expose", async () => {
    setSovereign({ sovereign: {} });
    const result = await invokeSovereign(SOVEREIGN_CHANNELS.kernelRings);
    expect(result).toMatchObject({ ok: false, error: { code: "unknown_channel" } });
  });

  it("dispatches by wire channel name with the payload", async () => {
    const seen: unknown[] = [];
    setSovereign({
      sovereign: {
        [SOVEREIGN_CHANNELS.kernelTraces]: async (payload: unknown) => {
          seen.push(payload);
          return { ok: true, data: [{ id: "t1" }] };
        },
      },
    });
    const result = await invokeSovereign(SOVEREIGN_CHANNELS.kernelTraces, { limit: 5 });
    expect(result).toEqual({ ok: true, data: [{ id: "t1" }] });
    expect(seen).toEqual([{ limit: 5 }]);
  });

  it("passes an engine refusal through as its envelope", async () => {
    setSovereign({
      sovereign: {
        [SOVEREIGN_CHANNELS.hudState]: async () => ({
          ok: false,
          error: { code: "not_ready", message: "no hud yet" },
        }),
      },
    });
    const result = await invokeSovereign(SOVEREIGN_CHANNELS.hudState);
    expect(result).toEqual({ ok: false, error: { code: "not_ready", message: "no hud yet" } });
  });

  it("flattens a thrown handler into transport_error", async () => {
    setSovereign({
      sovereign: {
        [SOVEREIGN_CHANNELS.fleetNodes]: async () => {
          throw new Error("socket gone");
        },
      },
    });
    const result = await invokeSovereign(SOVEREIGN_CHANNELS.fleetNodes);
    expect(result).toMatchObject({
      ok: false,
      error: { code: "transport_error", message: "socket gone" },
    });
  });

  it("wraps a bare value from an older handler as data", async () => {
    setSovereign({
      sovereign: {
        [SOVEREIGN_CHANNELS.routerStatus]: async () => ({ mode: "balanced" }),
      },
    });
    const result = await invokeSovereign(SOVEREIGN_CHANNELS.routerStatus);
    expect(result).toEqual({ ok: true, data: { mode: "balanced" } });
  });
});
