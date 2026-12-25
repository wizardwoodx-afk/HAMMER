import { describe, expect, it } from "vitest";
import { handoffBannerView } from "./handoff-banner";
import type { ComputerHandoffView } from "@shared/types";

function status(state: ComputerHandoffView["state"], reason = "Sign-in required"): ComputerHandoffView {
  const activeState: Exclude<ComputerHandoffView["state"], "idle" | "released"> =
    state === "taken" || state === "requested" || state === "expired" ? state : "requested";
  return {
    scope: "desktop",
    state,
    blocked: state !== "idle" && state !== "released",
    blockReason: null,
    active:
      state === "idle"
        ? null
        : {
            id: "h1",
            scope: "desktop",
            state: activeState,
            reason,
            ttlMs: 600_000,
            createdAt: "2026-12-15T08:00:00.000Z",
            expiresAt: "2026-12-15T08:10:00.000Z",
            events: [{ event: "requested", at: "2026-12-15T08:00:00.000Z", reason }],
          },
  };
}

describe("handoffBannerView", () => {
  it("stays hidden when idle, released, or absent", () => {
    expect(handoffBannerView(null)).toBeNull();
    expect(handoffBannerView(status("idle"))).toBeNull();
    expect(handoffBannerView(status("released"))).toBeNull();
  });

  it("surfaces the agent's reason when control is requested", () => {
    const view = handoffBannerView(status("requested", "Passkey prompt on the banking tab"));
    expect(view?.kind).toBe("requested");
    expect(view?.title).toContain("needs you at the computer");
    expect(view?.detail).toBe("Passkey prompt on the banking tab");
  });

  it("states the pause while taken and the hold-fast after expiry", () => {
    expect(handoffBannerView(status("taken"))?.kind).toBe("taken");
    expect(handoffBannerView(status("taken"))?.detail).toContain("paused");
    const expired = handoffBannerView(status("expired", "Captcha wall"));
    expect(expired?.kind).toBe("expired");
    expect(expired?.detail).toContain("stays paused");
    expect(expired?.detail).toContain("Captcha wall");
  });
});
