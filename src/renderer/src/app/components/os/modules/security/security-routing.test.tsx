import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useSelfImpulse } from "@/lib/stores/os-store";
import { SecurityModule } from "./index";

afterEach(() => {
  cleanup();
  useSelfImpulse.setState({ securityTab: "posture" });
});

describe("security section routing", () => {
  it("renders the section the store selects, not the default", () => {
    useSelfImpulse.setState({ securityTab: "audit" });
    render(<SecurityModule />);

    expect(
      screen.getByRole("button", { name: "Audit log" }).getAttribute("aria-pressed"),
    ).toBe("true");
    expect(screen.getByRole("button", { name: "Posture" }).getAttribute("aria-pressed")).toBe(
      "false",
    );
  });

  it("switches sections through the store", () => {
    render(<SecurityModule />);
    fireEvent.click(screen.getByRole("button", { name: "Keys" }));
    expect(useSelfImpulse.getState().securityTab).toBe("keys");
    expect(screen.getByText("No service keys here")).toBeTruthy();
  });
});
