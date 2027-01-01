import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useSelfImpulse } from "@/lib/stores/os-store";
import { SessionsToolbar } from "./toolbar";

/* Pin language over the unchanged persisted filter field (`starredOnly`). */

function renderToolbar() {
  render(
    <SessionsToolbar
      stats={{ total: 0, live: 0, sleeping: 0, cost: 0, starred: 0 }}
      spaces={[]}
      density="comfortable"
      onDensityChange={() => undefined}
    />,
  );
}

afterEach(() => {
  cleanup();
  useSelfImpulse.getState().resetSessionFilters();
});

describe("sessions toolbar pin language", () => {
  it("counts pins in the stat line only when there are pins", () => {
    renderToolbar();
    expect(screen.queryByText(/pinned/)).toBeNull();
    cleanup();
    render(
      <SessionsToolbar
        stats={{ total: 3, live: 1, sleeping: 0, cost: 0.5, starred: 2 }}
        spaces={[]}
        density="comfortable"
        onDensityChange={() => undefined}
      />,
    );
    expect(screen.getByText("2 pinned")).toBeTruthy();
    expect(screen.getByText((_, el) => el?.textContent?.trim() === "1 live")).toBeTruthy();
    expect(screen.queryByText(/starred/i)).toBeNull();
  });

  it("labels the filter chip Pinned and toggles the pinned-only filter", () => {
    renderToolbar();
    expect(screen.getByText("Pinned")).toBeTruthy();
    const chip = screen.getByRole("button", { name: "Show pinned sessions only" });
    expect(chip.getAttribute("aria-pressed")).toBe("false");

    fireEvent.click(chip);

    expect(useSelfImpulse.getState().sessionFilters.starredOnly).toBe(true);
    expect(chip.getAttribute("aria-pressed")).toBe("true");
  });

  it("toggles the archived view when the bridge offers it", () => {
    const onToggleArchived = vi.fn();
    render(
      <SessionsToolbar
        stats={{ total: 0, live: 0, sleeping: 0, cost: 0, starred: 0 }}
        spaces={[]}
        density="comfortable"
        onDensityChange={() => undefined}
        onToggleArchived={onToggleArchived}
      />,
    );
    const archived = screen.getByRole("button", { name: "Archived" });
    expect(archived.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(archived);
    expect(onToggleArchived).toHaveBeenCalledTimes(1);
  });
});
