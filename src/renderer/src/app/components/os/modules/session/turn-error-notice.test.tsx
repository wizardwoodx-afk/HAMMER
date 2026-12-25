import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useSelfImpulse } from "@/lib/stores/os-store";
import { TurnErrorNotice } from "./turn-error-notice";

const SENSITIVITY_BLOCK =
  "Sensitivity routing blocked this request (S2 pii): this data class requires a local endpoint, " +
  "and cloud redaction is not enabled for this request. Use a local model, or remove the sensitive material and retry.";

beforeEach(() => {
  useSelfImpulse.setState({ activeModule: "session", settingsTab: "general" });
});

afterEach(() => {
  cleanup();
});

describe("TurnErrorNotice", () => {
  it("turns a sensitivity block into real next steps, not a dead end", () => {
    render(<TurnErrorNotice message={SENSITIVITY_BLOCK} />);

    const alert = screen.getByRole("alert");

    /* the whole reason survives in the DOM - no truncation, no clamp */
    expect(alert.textContent).toContain(SENSITIVITY_BLOCK);
    expect(alert.querySelector(".truncate")).toBeNull();
    expect(
      alert.querySelector(".line-clamp-1, .line-clamp-2, .line-clamp-3, .line-clamp-4"),
    ).toBeNull();

    /* the message wraps anywhere instead of running under the edge at narrow widths */
    const message = screen.getByText(SENSITIVITY_BLOCK);
    expect(message.className).toContain("[overflow-wrap:anywhere]");

    /* elevation contract: layered soft shadow, rounded floating surface,
       wrapping layout - and no hard 1px border line */
    expect(alert.className).toContain("shadow-[");
    expect(alert.className).toMatch(/rounded-xl/);
    expect(alert.className).toContain("flex-wrap");
    expect(alert.className).not.toContain("border-destructive");
    expect(alert.className).not.toMatch(/(?:^|\s)border(?:\s|$)/);

    expect(screen.getByText(/Nothing left the device/)).toBeTruthy();
    expect(screen.getByText(/S2 pii/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Model settings" }));
    expect(useSelfImpulse.getState().activeModule).toBe("settings");
    expect(useSelfImpulse.getState().settingsTab).toBe("models");

    fireEvent.click(screen.getByRole("button", { name: "Providers" }));
    expect(useSelfImpulse.getState().settingsTab).toBe("providers");

    fireEvent.click(screen.getByRole("button", { name: "Policy status" }));
    expect(useSelfImpulse.getState().settingsTab).toBe("policies");
  });

  it("keeps an ordinary fault compact, with only Retry", () => {
    const onRetry = vi.fn();
    render(<TurnErrorNotice message="provider 500: overloaded" onRetry={onRetry} />);

    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain("Provider error 500: overloaded");
    expect(alert.className).toContain("shadow-[");
    expect(screen.queryByText(/Nothing left the device/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Model settings" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Retry/ }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("recognises the block inside a wrapped provider error", () => {
    render(
      <TurnErrorNotice
        message={`provider 400: {"message":"Sensitivity routing blocked this request (S3 credential): credential/financial material must not reach a cloud model endpoint."}`}
      />,
    );
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain(
      "credential/financial material must not reach a cloud model endpoint.",
    );
    expect(screen.getByText(/Nothing left the device/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Model settings" })).toBeTruthy();
  });
});
