/**
 * The isolation card speaks to a non-technical owner: every probe state has a
 * calm, plain-English face, and the confirm dialog is the only path to the
 * fixed setup call. A failed enable is one calm toast - never a silent no-op
 * and never a technical error wall.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { AgentVmProbeResult } from "@shared/types";
import { IsolationCard, IsolationNoticeBanner } from "./isolation-card";

const sonner = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn() }));
vi.mock("@/lib/orbit-toast", () => ({ toast: sonner }));

afterEach(() => {
  cleanup();
  sonner.error.mockClear();
  delete (window as unknown as { selfimpulse?: unknown }).selfimpulse;
});

function probe(overrides: Partial<AgentVmProbeResult> = {}): AgentVmProbeResult {
  return {
    platform: "unavailable",
    hypervisorPresent: false,
    virtualizationFirmware: null,
    osSupportsWhp: false,
    reason: "This version of Windows doesn't include the extra protection.",
    ...overrides,
  };
}

function stub(partial: Record<string, unknown>): void {
  (window as unknown as { selfimpulse: unknown }).selfimpulse = partial;
}

describe("IsolationCard", () => {
  it("celebrates a ready sandbox quietly and offers no setup", async () => {
    stub({
      vmStatus: async () =>
        probe({
          platform: "vm-ready",
          hypervisorPresent: true,
          osSupportsWhp: true,
          virtualizationFirmware: false,
          reason: undefined,
        }),
    });
    render(<IsolationCard />);
    expect(await screen.findByText("Secure sandbox ready")).toBeTruthy();
    expect(screen.getByText("Protected")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Turn on protection" })).toBeNull();
  });

  it("explains the optional protection and enables it only after the dialog", async () => {
    const enable = vi.fn(async () => ({ ok: true, restartRequired: true }));
    stub({
      vmStatus: async () =>
        probe({ platform: "can-enable", osSupportsWhp: true, virtualizationFirmware: true, reason: undefined }),
      vmEnable: enable,
    });
    render(<IsolationCard />);
    expect(
      await screen.findByText("Extra protection for your agents. One-time setup, needs a restart."),
    ).toBeTruthy();
    expect(enable).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Turn on protection" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(within(dialog).getByText("Turn on extra protection?")).toBeTruthy();
    expect(enable).not.toHaveBeenCalled();

    fireEvent.click(within(dialog).getByRole("button", { name: "Turn it on" }));
    await waitFor(() => expect(enable).toHaveBeenCalledTimes(1));
    expect(await screen.findByText("Restart to finish")).toBeTruthy();
    expect(screen.getByText(/Protection turns on after you restart/)).toBeTruthy();
  });

  it("lets the dialog be dismissed with Escape and never enables", async () => {
    const enable = vi.fn(async () => ({ ok: true, restartRequired: true }));
    stub({
      vmStatus: async () => probe({ platform: "can-enable", osSupportsWhp: true, virtualizationFirmware: true }),
      vmEnable: enable,
    });
    render(<IsolationCard />);
    fireEvent.click(await screen.findByRole("button", { name: "Turn on protection" }));
    const dialog = await screen.findByRole("alertdialog");
    fireEvent.keyDown(dialog, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(enable).not.toHaveBeenCalled();
  });

  it("honours Not now without hiding the way back in", async () => {
    stub({
      vmStatus: async () => probe({ platform: "can-enable", osSupportsWhp: true, virtualizationFirmware: true }),
      vmEnable: vi.fn(),
    });
    render(<IsolationCard />);
    fireEvent.click(await screen.findByRole("button", { name: "Not now" }));
    expect(screen.getByText("You can turn this on any time from here.")).toBeTruthy();
    expect(screen.getByText("Standard protection")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Turn on protection" })).toBeTruthy();
  });

  it("says Standard protection with a plain reason and a keyboard-expandable Learn more", async () => {
    stub({
      vmStatus: async () =>
        probe({ reason: "This computer's processor doesn't support the extra protection." }),
    });
    render(<IsolationCard />);
    expect(
      await screen.findByText("This computer's processor doesn't support the extra protection."),
    ).toBeTruthy();
    expect(screen.getByText("Standard protection")).toBeTruthy();

    const trigger = screen.getByRole("button", { name: "Learn more" });
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(trigger);
    await waitFor(() => expect(trigger.getAttribute("aria-expanded")).toBe("true"));
    expect(screen.getByText(/separate virtual computer around each agent/)).toBeTruthy();
    expect(screen.getByText(/How you use the app is the same in either mode/)).toBeTruthy();
  });

  it("falls back to Standard protection when the probe rejects", async () => {
    stub({
      vmStatus: async () => {
        throw new Error("powershell exploded");
      },
    });
    render(<IsolationCard />);
    expect(await screen.findByText("We couldn't check this computer's protection.")).toBeTruthy();
    expect(screen.getByText("Standard protection")).toBeTruthy();
    expect(screen.queryByText(/exploded/)).toBeNull();
  });

  it("stays calm with no bridge at all", async () => {
    render(<IsolationCard />);
    expect(await screen.findByText("We couldn't check this computer's protection.")).toBeTruthy();
    expect(screen.getByText("Standard protection")).toBeTruthy();
  });

  it("shows the cloud row disabled with the honest sentence", async () => {
    stub({ vmStatus: async () => probe({ platform: "vm-ready", osSupportsWhp: true }) });
    render(<IsolationCard />);
    await screen.findByText("Secure sandbox ready");
    expect(screen.getByText("Run agents in the cloud instead")).toBeTruthy();
    expect(screen.getByText("Cloud agents aren't available in this build.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Not available" }).hasAttribute("disabled")).toBe(true);
  });

  it("reports a refused enable instead of pretending protection is on", async () => {
    stub({
      vmStatus: async () =>
        probe({ platform: "can-enable", osSupportsWhp: true, virtualizationFirmware: true }),
      /* the Windows prompt was cancelled: the bridge answers ok: false */
      vmEnable: async () => ({ ok: false, restartRequired: false }),
    });
    render(<IsolationCard />);
    fireEvent.click(await screen.findByRole("button", { name: "Turn on protection" }));
    const dialog = await screen.findByRole("alertdialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Turn it on" }));

    await waitFor(() =>
      expect(sonner.error).toHaveBeenCalledWith(
        "Protection wasn't turned on",
        expect.objectContaining({}),
      ),
    );
    expect(screen.queryByText("Restart to finish")).toBeNull();
  });

  it("reports a thrown enable failure with its reason", async () => {
    stub({
      vmStatus: async () =>
        probe({ platform: "can-enable", osSupportsWhp: true, virtualizationFirmware: true }),
      vmEnable: async () => {
        throw new Error("elevation was denied");
      },
    });
    render(<IsolationCard />);
    fireEvent.click(await screen.findByRole("button", { name: "Turn on protection" }));
    const dialog = await screen.findByRole("alertdialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Turn it on" }));

    await waitFor(() =>
      expect(sonner.error).toHaveBeenCalledWith(
        "Protection wasn't turned on",
        expect.objectContaining({ description: "elevation was denied" }),
      ),
    );
    expect(screen.queryByText("Restart to finish")).toBeNull();
  });
});

describe("IsolationNoticeBanner", () => {
  it("appears once, then records the dismissal through the settings bridge", async () => {
    const saveSettings = vi.fn(async () => ({}));
    stub({
      vmStatus: async () => probe({ platform: "can-enable" }),
      getSettings: async () => ({ isolationNoticeSeen: false }),
      saveSettings,
    });
    render(<IsolationNoticeBanner />);
    expect(await screen.findByText("Agent protection on this computer")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Dismiss agent protection notice" }));
    await waitFor(() => expect(saveSettings).toHaveBeenCalledWith({ isolationNoticeSeen: true }));
    expect(screen.queryByText("Agent protection on this computer")).toBeNull();
  });

  it("stays hidden when the sandbox is already ready", async () => {
    const getSettings = vi.fn(async () => ({ isolationNoticeSeen: false }));
    stub({ vmStatus: async () => probe({ platform: "vm-ready" }), getSettings });
    render(<IsolationNoticeBanner />);
    await waitFor(() => expect(getSettings).toHaveBeenCalled());
    expect(screen.queryByText("Agent protection on this computer")).toBeNull();
  });

  it("stays hidden after a previous dismissal", async () => {
    const getSettings = vi.fn(async () => ({ isolationNoticeSeen: true }));
    stub({ vmStatus: async () => probe({ platform: "can-enable" }), getSettings });
    render(<IsolationNoticeBanner />);
    await waitFor(() => expect(getSettings).toHaveBeenCalled());
    expect(screen.queryByText("Agent protection on this computer")).toBeNull();
  });
});
