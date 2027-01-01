import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { PqStatusSection } from "./policies-tab";

/* The post-quantum card has three honest states - loading, unavailable
   (with the reason and a retry) and the value - and a failed read must never
   masquerade as "still checking". */

afterEach(() => {
  cleanup();
  delete (window as unknown as { selfimpulse?: unknown }).selfimpulse;
});

const posture = {
  enabled: true,
  mlkem768: true,
  mldsa65: true,
  x25519: true,
  detail: "Hybrid wrapping is active.",
};

describe("PqStatusSection", () => {
  it("shows the rejection with a retry, then the value after the retry", async () => {
    const pqStatus = vi
      .fn()
      .mockRejectedValueOnce(new Error("pq module missing"))
      .mockResolvedValueOnce(posture);
    (window as unknown as { selfimpulse: unknown }).selfimpulse = { pqStatus };

    render(<PqStatusSection />);

    expect(await screen.findByText("Quantum posture unavailable")).toBeTruthy();
    expect(screen.getByText("pq module missing")).toBeTruthy();
    expect(screen.queryByText(/Checking this build's quantum posture/)).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Retry" }));

    expect(await screen.findByText(/Active — audit signatures dual-signed/)).toBeTruthy();
    expect(screen.getByText("Hybrid wrapping is active.")).toBeTruthy();
    expect(pqStatus).toHaveBeenCalledTimes(2);
  });

  it("says the bridge is unavailable when the window exposes no pqStatus", async () => {
    render(<PqStatusSection />);

    expect(await screen.findByText("Quantum posture unavailable")).toBeTruthy();
    expect(screen.getByText(/does not expose the quantum posture/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
  });
});
