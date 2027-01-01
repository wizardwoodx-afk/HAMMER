import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ProfileModule } from "./index";

/* The profile reads the settings manifest: a failed read is surfaced with a
   retry instead of silently rendering the fallback identity as if stored. */

afterEach(() => {
  cleanup();
  delete (window as unknown as { selfimpulse?: unknown }).selfimpulse;
});

describe("ProfileModule", () => {
  it("surfaces a settings read failure with a retry", async () => {
    const getSettings = vi.fn(async () => {
      throw new Error("manifest locked");
    });
    (window as unknown as { selfimpulse: unknown }).selfimpulse = { getSettings };

    render(<ProfileModule />);

    expect(await screen.findByText(/Could not read this workspace's settings: manifest locked/)).toBeTruthy();

    const before = getSettings.mock.calls.length;
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(getSettings.mock.calls.length).toBeGreaterThan(before));
  });
});
